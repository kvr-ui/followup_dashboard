// The Bigin Sync button: bring in what changed in Bigin since the last poll, now.
//
// The work is the background polls' own (tasks, contacts, deals, calls), so a button
// press and a poll can never disagree. What is added here is the control around it:
//
//   - ONE run at a time and at most one a minute, over every user and every server.
//     Beta and production share a database and a Bigin account, so the lock lives in
//     the database (models/SyncLock) and is taken in one atomic write.
//   - A run whose server died is taken over once its heartbeat stops.
//   - When Bigin says "too many requests", everybody pauses for 5 minutes.
//   - It ends only when this server's page caches hold the new data. They hand out the
//     old copy once more after a write, and the person would see nothing change.
//
// The FULL sync (admins) is the same run reading everything: every deal, lead and
// follow-up, and 30 days of calls, writing only what differs from ours. It also drops
// leads deleted in Bigin. One every 30 minutes, under the same lock.
//
// It reads Bigin and never writes to it.
const crypto = require('crypto');
const SyncLock = require('../models/SyncLock');
const zoho = require('./zoho');

const ID = 'bigin';
const GAP_MS = 60 * 1000; // between runs
const RETRY_MS = 15 * 1000; // after a failure
const THROTTLE_MS = 5 * 60 * 1000;
const FULL_GAP_MS = 30 * 60 * 1000;
const FULL_RETRY_MS = 5 * 60 * 1000; // after one that failed, wholly or in part
const HEARTBEAT_MS = 10 * 1000;
const DEAD_AFTER_MS = 60 * 1000;
const MAX_RUN_MS = 15 * 60 * 1000; // a first run after days without the polls is long

// Required at call time: these reach most of the app.
const PARTS = [
  ['follow-ups', (o) => require('./taskSync').syncTasksNow(o)],
  ['leads', (o) => require('../modules/calls/services/scheduler').syncContactsNow(o)],
  ['deals', (o) => require('../modules/calls/services/scheduler').syncDealsNow(o)],
  ['calls', (o) => require('../modules/calls/services/scheduler').syncBiginCallsNow(o)],
];

/** Zoho reports a refusal in several ways; see zohoFetch and getAccessToken. */
const isThrottle = (err) =>
  /rate.?limit|too many|limit exceeded|exceeded .*limit|access denied/i.test((err && err.message) || '');

// ---------------------------------------------------------------------------
// Page caches
// ---------------------------------------------------------------------------

let cachesAt = Date.now(); // they hold every sync that finished up to here
let reloading = null;

async function reloadCaches() {
  // The task list first: the lead list is built from it.
  await require('../controllers/taskController').reloadTaskCache();
  require('../modules/ads/services/sourceRollup').invalidate();
  await Promise.all([
    require('../modules/leads/services/leadList').reloadLeadListCache(),
    require('../modules/leads/services/funnel').reloadFunnelCache(),
    require('../modules/calls/services/journeyCache').reload(),
    require('../controllers/analyticsController').reloadAnalyticsCache(),
    require('../modules/vsl/services/taskIndex').reloadTaskIndex(),
  ]);
}

/** Never throws: a cache that will not rebuild refreshes itself within a minute. */
function catchUpCaches() {
  if (!reloading) {
    reloading = module.exports
      .reloadCaches()
      .catch((err) => console.warn('[bigin sync] page caches:', err.message))
      .finally(() => {
        reloading = null;
      });
  }
  return reloading;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/**
 * Take the lock if no run is alive and the last one is long enough ago. Atomic.
 * A full sync answers to its own gap, not the quick one's minute, but to Bigin's
 * refusal like any other.
 */
async function claim(runId, now, full) {
  const at = new Date(now);
  const rested = full
    ? { $or: [{ throttled: { $ne: true } }, { nextAllowedAt: { $lte: at } }] }
    : { nextAllowedAt: { $lte: at } };
  const fullRested = full
    ? { $and: [{ $or: [{ fullNextAllowedAt: null }, { fullNextAllowedAt: { $lte: at } }] }] }
    : {};
  try {
    await SyncLock.findOneAndUpdate(
      {
        _id: ID,
        $or: [
          { status: { $ne: 'running' }, ...rested },
          { status: 'running', heartbeatAt: { $lt: new Date(now - DEAD_AFTER_MS) } },
        ],
        ...fullRested,
      },
      {
        $set: {
          status: 'running',
          full,
          runId,
          startedAt: at,
          heartbeatAt: at,
          // From the start, so a run cut short by a restart counts too.
          ...(full ? { fullAt: at, fullNextAllowedAt: new Date(now + FULL_GAP_MS) } : {}),
        },
      },
      { upsert: true }
    );
    return true;
  } catch (err) {
    // The document exists but did not match, so the upsert tried to add a second one.
    if (err.code === 11000) return false;
    throw err;
  }
}

async function runParts(full) {
  const results = await Promise.allSettled(module.exports.PARTS.map(([, pull]) => pull({ full })));
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    const [name] = module.exports.PARTS[i];
    console.warn(`[bigin sync] ${name} failed:`, r.reason && r.reason.message);
    failed.push({ name, err: r.reason });
  });
  return failed;
}

/** The whole run, from lock to result. Never throws. */
async function run(runId, startedAt, full) {
  const beat = setInterval(() => {
    SyncLock.updateOne({ _id: ID, runId }, { $set: { heartbeatAt: new Date() } }).catch(() => {});
  }, HEARTBEAT_MS);
  let deadline;
  let result;
  try {
    const failed = await Promise.race([
      runParts(full),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('took too long')), MAX_RUN_MS);
      }),
    ]);
    const throttled = failed.some((f) => isThrottle(f.err));
    const all = failed.length === module.exports.PARTS.length;
    // Also after a partial failure: the parts that worked are to be seen.
    if (!all) {
      if (reloading) await reloading; // began before these writes
      await catchUpCaches();
    }
    result = all
      ? { status: 'error', error: 'Bigin could not be read. Try again in a moment.', skipped: [] }
      : { status: 'success', error: null, skipped: failed.map((f) => f.name) };
    result.throttled = throttled;
    if (throttled && all) result.error = 'Bigin is limiting requests right now. Try again in 5 minutes.';
  } catch (err) {
    console.warn('[bigin sync] failed:', err.message);
    result = { status: 'error', error: 'The sync did not finish. Try again in a moment.', skipped: [], throttled: false };
  } finally {
    clearInterval(beat);
    clearTimeout(deadline);
  }

  const finishedAt = new Date();
  const pause = result.throttled ? THROTTLE_MS : result.status === 'error' ? RETRY_MS : GAP_MS;
  if (result.status === 'success') cachesAt = finishedAt.getTime();
  await SyncLock.updateOne(
    { _id: ID, runId },
    {
      $set: {
        ...result,
        finishedAt,
        nextAllowedAt: new Date(finishedAt.getTime() + pause),
        ...(full && (result.error || result.skipped.length)
          ? { fullNextAllowedAt: new Date(finishedAt.getTime() + FULL_RETRY_MS) }
          : {}),
        ...(result.status === 'success' ? { lastSyncedAt: new Date(startedAt) } : {}),
      },
    }
  ).catch((err) => console.warn('[bigin sync] could not save the result:', err.message));
}

const secondsOr = (ms) =>
  ms > 90 * 1000 ? `${Math.ceil(ms / 60000)} minutes` : `${Math.max(1, Math.ceil(ms / 1000))} seconds`;

const minutes = (ms, round) => {
  const n = round(ms / 60000);
  return n === 1 ? '1 minute' : `${n} minutes`;
};

/** Why a full sync may not start now. */
function whyNotFull(last, now) {
  if (last.status === 'running') {
    return { waitMs: 5000, message: 'Sync Bigin is running. Try again in a few seconds.' };
  }
  const throttleMs = last.throttled ? new Date(last.nextAllowedAt).getTime() - now : 0;
  if (throttleMs > 0) {
    return { waitMs: throttleMs, message: `Bigin is limiting requests right now. Try again in ${secondsOr(throttleMs)}.` };
  }
  const ago = now - new Date(last.fullAt || now).getTime();
  const waitMs = Math.max(1000, new Date(last.fullNextAllowedAt || now).getTime() - now);
  return {
    waitMs,
    message:
      `Full Bigin sync ran ${ago < 60000 ? 'less than a minute' : minutes(ago, Math.floor)} ago. ` +
      `Try again in ${minutes(waitMs, Math.ceil)}, or use Sync Bigin for the latest changes.`,
  };
}

/**
 * Start a run, or say why not.
 * @param {{full?: boolean}} [options]
 * @returns {Promise<{state: 'started'|'running'|'fresh'} | {state: 'wait', waitMs: number, message: string}>}
 */
async function start({ full = false } = {}) {
  const now = Date.now();
  const runId = crypto.randomUUID();
  if (await claim(runId, now, full)) {
    run(runId, now, full); // not awaited; it never throws
    return { state: 'started' };
  }

  const last = await SyncLock.findById(ID).lean();
  if (!last || (last.status === 'running' && (!full || last.full))) return { state: 'running' };
  if (full) return { state: 'wait', ...whyNotFull(last, now) };
  if (last.status === 'success' && !last.throttled) return { state: 'fresh' };
  const waitMs = Math.max(0, new Date(last.nextAllowedAt).getTime() - now);
  return {
    state: 'wait',
    waitMs,
    message: last.throttled
      ? `Bigin is limiting requests right now. Try again in ${secondsOr(waitMs)}.`
      : `The last sync failed. Try again in ${secondsOr(waitMs)}.`,
  };
}

/** Is a run out, how did the last end, how old is the data. */
async function status() {
  const last = await SyncLock.findById(ID).lean();
  if (!last) return { running: false, error: null, skipped: [], lastSyncedAt: null, lastFullAt: null };
  const running =
    last.status === 'running' && Date.now() - new Date(last.heartbeatAt).getTime() < DEAD_AFTER_MS;
  const died = last.status === 'running' && !running;
  // Another server did the sync: this one's caches do not know yet.
  if (last.status === 'success' && new Date(last.finishedAt).getTime() > cachesAt) {
    await catchUpCaches();
    cachesAt = Math.max(cachesAt, new Date(last.finishedAt).getTime());
  }
  return {
    running,
    error: died ? 'The sync was interrupted. Try again.' : last.status === 'error' ? last.error : null,
    skipped: last.status === 'success' ? last.skipped || [] : [],
    lastSyncedAt: last.lastSyncedAt || null,
    lastFullAt: last.fullAt || null,
  };
}

module.exports = { start, status, isConfigured: zoho.isConfigured, isThrottle, PARTS, reloadCaches };
