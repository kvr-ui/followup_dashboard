// Background jobs for the ads module: keep the Meta mirror fresh.
//
// Two jobs. The LEAD POLL reads only the last two days of form leads every
// LEAD_SYNC_INTERVAL_MINUTES (15), so a new lead's answers show up while a rep is
// still calling them. It runs only where the full sync is switched on.
//
// The FULL SYNC: SYNC_INTERVAL_MINUTES set and positive => a full sync on that
// cadence (1440 = daily, which is what ad reporting actually needs — Meta's own
// numbers move for a day or two after the fact). Unset or zero => nothing starts,
// and a sync can still be triggered by hand from the admin API.
//
// Unlike the call jobs there is no webhook fast path here: Meta has no push for
// insights, so this poll IS the data path.
const { syncAll, isSyncing } = require('./syncAll');
const { syncAllLeads } = require('./syncLeads');
const meta = require('./metaClient');
const AdSyncRun = require('../models/AdSyncRun');

const SYNC_INTERVAL_MIN = Number(process.env.SYNC_INTERVAL_MINUTES || 0);

// The retired CRM waited a full interval before its first run. With a daily
// interval that leaves a fresh deploy showing up to a day-old numbers, so run once
// shortly after boot instead — late enough that startup isn't competing with a
// long Meta pull, and after the call jobs' 20/60/90s stagger.
const FIRST_RUN_DELAY_MS = Number(process.env.AD_SYNC_FIRST_RUN_DELAY_MS || 120 * 1000);

// ...but "run once after boot" must not mean "run on EVERY boot". Under nodemon
// the server restarts on each saved file, and on 12 Dec 2026 that fired a full
// Meta pull every ~5 minutes until Meta throttled the ad account ("too many
// calls to this ad-account"), and each throttled retry kept the block going.
// So the first run is pushed back by the sync's own history:
//   - a full sync that SUCCEEDED within the interval => wait out the interval;
//   - any full sync ATTEMPTED within the cool-down (success, error, or killed
//     mid-run by a restart) => wait out the cool-down.
const RETRY_COOLDOWN_MS = Number(process.env.AD_SYNC_COOLDOWN_MS || 30 * 60 * 1000);

/**
 * Milliseconds until the first sync after boot. Pure, so it can be tested.
 *
 * @param {{now: number, intervalMs: number, lastSuccessAt?: Date|null, lastAttemptAt?: Date|null}} p
 */
function firstRunDelay({ now, intervalMs, lastSuccessAt, lastAttemptAt }) {
  let at = now + FIRST_RUN_DELAY_MS;
  if (lastSuccessAt) at = Math.max(at, new Date(lastSuccessAt).getTime() + intervalMs);
  if (lastAttemptAt) at = Math.max(at, new Date(lastAttemptAt).getTime() + RETRY_COOLDOWN_MS);
  return at - now;
}

async function computeFirstRunDelay(intervalMs) {
  try {
    const [lastSuccess, lastAttempt] = await Promise.all([
      AdSyncRun.findOne({ resource: 'all', status: 'success' }, { startedAt: 1 }).sort({ startedAt: -1 }).lean(),
      AdSyncRun.findOne({ resource: 'all' }, { startedAt: 1 }).sort({ startedAt: -1 }).lean(),
    ]);
    return firstRunDelay({
      now: Date.now(),
      intervalMs,
      lastSuccessAt: lastSuccess && lastSuccess.startedAt,
      lastAttemptAt: lastAttempt && lastAttempt.startedAt,
    });
  } catch (err) {
    // Can't read the history: fall back to the plain boot delay.
    console.warn('[ads sync] could not read sync history:', err.message);
    return FIRST_RUN_DELAY_MS;
  }
}

let running = false;

/**
 * Run a full sync, swallowing failures. Every failure is already logged and
 * written to an AdSyncRun row by runTracked; re-throwing here would take an
 * unhandled rejection out of a timer callback and kill the process.
 */
async function runSync() {
  if (running) return;
  running = true;
  try {
    const result = await syncAll();
    console.log('[ads sync] complete:', result);
  } catch (err) {
    console.warn('[ads sync] failed:', err.message);
  } finally {
    running = false;
  }
}

// ---------------------------------------------------------------------------
// Lead poll
// ---------------------------------------------------------------------------

// 0 turns the poll off and leaves leads to the full sync.
const LEAD_SYNC_INTERVAL_MIN = Number(process.env.LEAD_SYNC_INTERVAL_MINUTES || 15);
const LEAD_FIRST_RUN_DELAY_MS = 60 * 1000;
// Generous overlap: re-reading a lead is a no-op upsert, and the full sync
// covers anything missed in a longer outage.
const LEAD_LOOKBACK_MS = 2 * 24 * 60 * 60 * 1000;

let leadPollRunning = false;
let lastLeadError = null;

/**
 * Read recent leads. Never throws.
 *
 * The sync history gets a row only when the outcome CHANGES (a new failure, or
 * the recovery from one): a row per poll would push the full syncs out of it.
 */
async function runLeadPoll() {
  // A full sync reads the leads itself, as its last stage.
  if (leadPollRunning || isSyncing()) return;
  leadPollRunning = true;
  const startedAt = new Date();
  let error = null;
  let count = 0;
  try {
    count = await syncAllLeads({ sinceMs: startedAt.getTime() - LEAD_LOOKBACK_MS });
  } catch (err) {
    error = err.message;
    console.warn('[lead poll] failed:', error);
  }
  try {
    if (error !== lastLeadError) {
      await AdSyncRun.create({
        resource: 'leads',
        status: error ? 'error' : 'success',
        recordsUpserted: count,
        ...(error ? { error } : {}),
        startedAt,
        finishedAt: new Date(),
      });
      lastLeadError = error;
    }
  } catch (err) {
    console.warn('[lead poll] could not write sync history:', err.message);
  } finally {
    leadPollRunning = false;
  }
}

function start() {
  if (!SYNC_INTERVAL_MIN || SYNC_INTERVAL_MIN <= 0) {
    console.log('Ad sync disabled (set SYNC_INTERVAL_MINUTES to enable).');
    return;
  }
  if (!meta.isConfigured()) {
    console.log('Ad sync disabled (META_ACCESS_TOKEN / META_AD_ACCOUNT_ID not set).');
    return;
  }

  if (LEAD_SYNC_INTERVAL_MIN > 0) {
    console.log(`Meta lead poll: every ${LEAD_SYNC_INTERVAL_MIN}m`);
    setTimeout(() => {
      runLeadPoll();
      setInterval(runLeadPoll, LEAD_SYNC_INTERVAL_MIN * 60 * 1000);
    }, LEAD_FIRST_RUN_DELAY_MS);
  }

  const intervalMs = SYNC_INTERVAL_MIN * 60 * 1000;
  computeFirstRunDelay(intervalMs).then((delay) => {
    console.log(`Ad sync: every ${SYNC_INTERVAL_MIN}m (first run in ${Math.round(delay / 60000)}m)`);
    // The steady cadence starts from the first run, not from boot, so a restart
    // can never bring the next sync forward.
    setTimeout(() => {
      runSync();
      setInterval(runSync, intervalMs);
    }, delay);
  });
}

module.exports = { start, runSync, runLeadPoll, firstRunDelay };
