// The full Meta → MongoDB sync, and the audit trail around it.
//
// Order is a dependency order, not a preference: campaigns → creatives → ad sets →
// ads → insights. Each stage validates its foreign keys against what is already
// local (see syncHelpers.js), so running ads before ad sets would null out every
// adsetId. Leads run last and are allowed to fail on their own.
//
// Every stage writes an AdSyncRun row — `running` when it starts, then `success`
// with a count or `error` with the message — and the whole run gets one more row
// under the resource `all`. That is the sync history the admin UI reads, and it is
// the only way to answer "why is yesterday missing" after the fact.
const AdSyncRun = require('../models/AdSyncRun');
const meta = require('./metaClient');
const { istDayKey } = require('../../../utils/dates');
const { syncCampaigns } = require('./syncCampaigns');
const { syncCreatives } = require('./syncCreatives');
const { syncAdsets } = require('./syncAdsets');
const { syncAds } = require('./syncAds');
const { syncInsights } = require('./syncInsights');
const { syncAllLeads } = require('./syncLeads');

const INSIGHT_LOOKBACK_DAYS = Number(process.env.AD_INSIGHT_LOOKBACK_DAYS || 30);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Raised when a second sync is requested while one is still running. */
class SyncInProgressError extends Error {
  constructor() {
    super('A sync is already in progress. Try again once it finishes.');
    this.name = 'SyncInProgressError';
  }
}

/**
 * Retry a stage when Meta rate-limits us, backing off exponentially. Every stage
 * is idempotent (upsert / upsert-and-prune), so re-running one is always safe.
 */
async function withRateLimitRetry(fn, attempts = 3) {
  let delayMs = 2000;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!meta.isRateLimitError(err) || i >= attempts - 1) throw err;
      console.warn(`[ads sync] rate limited; retrying in ${delayMs}ms (${i + 1}/${attempts - 1})`);
      await sleep(delayMs);
      delayMs *= 2;
    }
  }
}

/** How many records a stage wrote: a count, or the sum of a result object's counts. */
function countOf(result) {
  if (typeof result === 'number') return result;
  if (result && typeof result === 'object') {
    return Object.values(result).reduce((sum, v) => sum + (typeof v === 'number' ? v : 0), 0);
  }
  return 0;
}

/**
 * Run one unit of sync work, recording exactly one AdSyncRun row for it.
 * Errors are logged, written to the row, and re-thrown to the caller — it is the
 * caller (the scheduler, or the admin route) that decides whether to swallow them.
 *
 * @param {string} resource  campaigns | creatives | adsets | ads | insights | leads | all
 * @param {() => Promise<any>} fn
 * @param {{retry?: boolean}} [options]  retry defaults to true; the wrapping `all`
 *        row turns it off so a rate limit doesn't re-run the entire sync.
 */
async function runTracked(resource, fn, options = {}) {
  const run = await AdSyncRun.create({ resource, status: 'running' });
  try {
    const result = options.retry === false ? await fn() : await withRateLimitRetry(fn);
    await AdSyncRun.findByIdAndUpdate(run._id, {
      status: 'success',
      recordsUpserted: countOf(result),
      ...(result && result.rateLimited ? { rateLimited: true } : {}),
      finishedAt: new Date(),
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[ads sync] ${resource} failed:`, message);
    await AdSyncRun.findByIdAndUpdate(run._id, {
      status: 'error',
      error: message,
      ...(meta.isRateLimitError(err) ? { rateLimited: true } : {}),
      finishedAt: new Date(),
    });
    throw err;
  }
}

/** Default insights window: the last 30 days, as IST calendar dates. */
function defaultInsightRange() {
  const now = Date.now();
  // IST YYYY-MM-DD, not UTC: a UTC date shifts the day boundary and the synced
  // window stops matching what the UI filters on.
  return { from: istDayKey(now - INSIGHT_LOOKBACK_DAYS * 86400000), to: istDayKey(now) };
}

/**
 * Rebuild the cost-per-lead cache off the freshly synced insights.
 *
 * Required lazily and failure-tolerant on purpose: the cache belongs to the
 * attribution work and may not be present yet, and a cache that won't rebuild is a
 * stale dashboard number, not a reason to fail a sync that already wrote its data.
 */
async function rebuildCplCache() {
  try {
    // eslint-disable-next-line global-require
    const cplCache = require('./cplCache');
    await cplCache.rebuild();
  } catch (err) {
    console.warn('[ads sync] CPL cache rebuild skipped:', err.message);
  }
}

// Guards against overlapping runs — the scheduler firing while a manual "Sync now"
// is in flight would have both racing on the same insight rows.
let syncInProgress = false;

// The Sync button's short run, while it is out. See syncNow.
let quickRun = null;

// How the last run ended, full or quick, for the Sync button to report.
let lastOutcome = { at: 0, error: null, skipped: [] };

/** Is any sync, full or quick, running right now? */
function isSyncing() {
  return syncInProgress || Boolean(quickRun);
}

async function runSyncAll(range) {
  const campaigns = await runTracked('campaigns', syncCampaigns);
  // Best-effort: a creatives failure costs MetaAd.creativeId on new ads, not the
  // spend data below. Letting it throw is what froze every stage after it.
  let creatives = 0;
  try {
    creatives = await runTracked('creatives', syncCreatives);
  } catch (err) {
    console.warn('[ads sync] creatives stage failed, continuing:', err.message);
  }
  const adsets = await runTracked('adsets', syncAdsets);
  const ads = await runTracked('ads', syncAds);

  // Insights are pulled twice: per campaign for the breakdowns, and at account
  // level for Meta's own totals. The two are compared in the reconciliation
  // endpoint — a gap between them is spend not attached to any campaign.
  const insights = await runTracked('insights', () =>
    syncInsights({ from: range.from, to: range.to, level: 'campaign' })
  );
  const accountInsights = await runTracked('insights:account', () =>
    syncInsights({ from: range.from, to: range.to, level: 'account' })
  );
  // Per ad, for the Ad Performance tab's ad set / ad spend. Best-effort like
  // leads: losing it costs that breakdown, not the campaign numbers above.
  let adInsights = 0;
  try {
    adInsights = await runTracked('insights:ad', () =>
      syncInsights({ from: range.from, to: range.to, level: 'ad' })
    );
  } catch (err) {
    console.warn('[ads sync] ad-level insights failed, continuing:', err.message);
  }

  // Leads are best-effort: the form ids are configured separately and the
  // permission is separate too, so a failure here must not lose the spend data
  // the four stages above just wrote.
  let leads = 0;
  try {
    leads = await runTracked('leads', syncAllLeads);
  } catch (err) {
    console.warn('[ads sync] leads stage failed, continuing:', err.message);
  }

  await rebuildCplCache();

  return { campaigns, creatives, adsets, ads, insights, accountInsights, adInsights, leads };
}

/**
 * Full sync. Only one may run at a time; a concurrent call throws
 * SyncInProgressError rather than queueing, so the admin endpoint can say so.
 *
 * @param {{from?:string, to?:string}} [range] insight window, YYYY-MM-DD.
 *        Defaults to the last 30 days.
 */
async function syncAll(range) {
  if (!meta.isConfigured()) {
    throw new Error('Meta is not configured (set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID)');
  }
  if (syncInProgress) throw new SyncInProgressError();

  const window = { ...defaultInsightRange(), ...(range || {}) };

  syncInProgress = true;
  let startedAt = Date.now();
  try {
    // Wait for a quick run rather than refuse: the daily sync must not lose its
    // turn because somebody had just pressed Sync.
    if (quickRun) await quickRun;
    startedAt = Date.now();
    const result = await runTracked('all', () => runSyncAll(window), { retry: false });
    lastOutcome = { at: startedAt, error: null, skipped: [] };
    return result;
  } catch (err) {
    lastOutcome = { at: startedAt, error: describe(err), skipped: [] };
    throw err;
  } finally {
    syncInProgress = false;
  }
}

// ---------------------------------------------------------------------------
// Limits on the two buttons
// ---------------------------------------------------------------------------
//
// Read from the AdSyncRun history, not kept in memory: a restart must not reset
// them, and every server on this database (beta, production) uses the same Meta
// ad accounts. The daily sync is not held back by either.

const FULL_SYNC_GAP_MS = 30 * 60 * 1000;
const THROTTLE_PAUSE_MS = 5 * 60 * 1000;

const minutes = (n) => (n === 1 ? '1 minute' : `${n} minutes`);

/** Why no sync may be started now because Meta is throttling us, or null. */
async function throttlePause(now = Date.now()) {
  const run = await AdSyncRun.findOne({
    rateLimited: true,
    finishedAt: { $gt: new Date(now - THROTTLE_PAUSE_MS) },
  })
    .sort({ finishedAt: -1 })
    .lean();
  if (!run) return null;
  const waitMs = Math.min(new Date(run.finishedAt).getTime() + THROTTLE_PAUSE_MS - now, THROTTLE_PAUSE_MS);
  return {
    waitMs,
    message: `Meta is limiting requests right now. Try again in ${minutes(Math.ceil(waitMs / 60000))}.`,
  };
}

/**
 * Why a full sync may not be started by hand now, or null. Every attempt counts,
 * failed ones too: on 12 Dec 2026 it was repeated attempts that got us throttled.
 */
async function fullSyncPause(now = Date.now()) {
  const paused = await throttlePause(now);
  if (paused) return paused;

  const run = await AdSyncRun.findOne({ resource: 'all' }).sort({ startedAt: -1 }).lean();
  if (!run) return null;
  const ago = Math.max(0, now - new Date(run.startedAt).getTime());
  if (ago >= FULL_SYNC_GAP_MS) return null;

  const waitMs = FULL_SYNC_GAP_MS - ago;
  const mins = Math.floor(ago / 60000);
  const did = { success: 'ran', error: 'failed' }[run.status] || 'started';
  return {
    waitMs,
    message:
      `Full sync ${did} ${mins ? minutes(mins) : 'less than a minute'} ago. ` +
      `Try again in ${minutes(Math.ceil(waitMs / 60000))}, or use Sync Meta for today's figures.`,
  };
}

// ---------------------------------------------------------------------------
// Quick sync — the Sync button
// ---------------------------------------------------------------------------

// Pressing Sync again this soon shows the figures just fetched. Meta throttles the
// ad account when it is asked too often (12 Dec 2026), and then nobody gets any.
const FRESH_MS = 60 * 1000;
const LEAD_LOOKBACK_MS = 2 * 86400000;

/** A failed run, in words an admin can act on. */
function describe(err) {
  if (meta.isRateLimitError(err)) return 'Meta is limiting requests right now. Try again in 5 minutes.';
  return err instanceof Error ? err.message : String(err);
}

/** This month so far, and always the last 7 days: what Meta may still be changing. */
function quickRange(now = Date.now()) {
  const to = istDayKey(now);
  const week = istDayKey(now - 6 * 86400000);
  const month = `${to.slice(0, 7)}-01`;
  return { from: week < month ? week : month, to };
}

/**
 * What can have moved since the last full sync: campaign status and budgets, spend,
 * and new leads. Creatives and older days stay with the full sync.
 * Resolves to the best-effort parts that failed.
 */
async function runQuickSync() {
  const range = { ...quickRange(), bulk: true };
  await syncCampaigns();
  await syncAdsets();

  // Settled, not raced: nothing may still be writing once the run is reported over.
  const parts = [
    ['account spend', syncInsights({ ...range, level: 'account' }), true],
    ['campaign spend', syncInsights({ ...range, level: 'campaign' }), true],
    ['spend per ad', syncInsights({ ...range, level: 'ad' }), false],
    ['new leads', syncAllLeads({ sinceMs: Date.now() - LEAD_LOOKBACK_MS }), false],
  ];
  const results = await Promise.allSettled(parts.map(([, work]) => work));

  const skipped = [];
  let failure = null;
  let rateLimited = false;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    const [name, , required] = parts[i];
    console.warn(`[ads sync] quick: ${name} failed:`, r.reason && r.reason.message);
    if (meta.isRateLimitError(r.reason)) rateLimited = true;
    if (required) failure = failure || r.reason;
    else skipped.push(name);
  });
  // A throttle outranks any other failure: it is the one that must pause the buttons.
  if (failure) throw rateLimited ? results.find((r) => meta.isRateLimitError(r.reason)).reason : failure;

  await rebuildCplCache();
  return { skipped, rateLimited, records: results.reduce((sum, r) => sum + countOf(r.value), 0) };
}

/**
 * Fetch the current figures from Meta now. Never waits and never throws; watch
 * syncStatus() for the end of the run.
 * @returns {'started'|'running'|'fresh'}
 */
function syncNow() {
  if (isSyncing()) return 'running';
  if (!lastOutcome.error && Date.now() - lastOutcome.at < FRESH_MS) return 'fresh';

  const startedAt = Date.now();
  quickRun = runTracked('quick', runQuickSync, { retry: false })
    .then(
      ({ skipped }) => {
        lastOutcome = { at: startedAt, error: null, skipped };
      },
      (err) => {
        lastOutcome = { at: startedAt, error: describe(err), skipped: [] };
      }
    )
    .finally(() => {
      quickRun = null;
    });
  return 'started';
}

/** Is a sync running, and how did the last one end? In memory, so only this process's runs. */
function syncStatus() {
  return { running: isSyncing(), error: lastOutcome.error, skipped: lastOutcome.skipped };
}

module.exports = {
  syncAll,
  runTracked,
  syncNow,
  syncStatus,
  throttlePause,
  fullSyncPause,
  quickRange,
  isSyncing,
  SyncInProgressError,
  defaultInsightRange,
};
