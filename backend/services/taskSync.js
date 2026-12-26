// Reconcile poll for Bigin TASKS — the safety net the v1 task webhook never had.
//
// `POST /webhook` was the only way a task ever reached us. When it fails (a dead
// tunnel, a Zoho Flow outage, us being down), that task is gone: nothing else
// ever looks for it. Calls and deals at least had a poll. Tasks did not.
//
// This closes that hole. Same shape as the call/deal reconcilers.
const zoho = require('./zoho');
const Task = require('../models/Task');
const { upsertTask, taskSummary } = require('./taskStore');
const { sinceFor, commit, fmtWindow } = require('./lookback');
const { waitUntil } = require('../utils/waitUntil');

const TASK_POLL_MIN = Number(process.env.TASK_POLL_MINUTES || 15);

let running = false;

/** Pull tasks modified since a given time, newest first, stopping once we pass it. */
async function fetchTasksModifiedSince(since) {
  const tasks = [];
  let page = 1;

  for (;;) {
    const r = await zoho.apiGet(
      `/Tasks?per_page=200&page=${page}&sort_by=Modified_Time&sort_order=desc`
    );
    if (!r.ok) throw new Error(r.error || 'Failed to fetch tasks');
    const rows = (r.json && r.json.data) || [];
    if (!rows.length) break;

    let reachedOlder = false;
    for (const t of rows) {
      const mt = new Date(t.Modified_Time || t.Created_Time).getTime();
      if (mt < since) {
        reachedOlder = true;
        break;
      }
      tasks.push(t);
    }
    if (reachedOlder || !r.json.info || !r.json.info.more_records) break;
    page += 1;
  }
  return tasks;
}

/**
 * First run only: we have no cursor, so open the window at the newest task we
 * already hold — which is where the webhooks stopped delivering.
 *
 * Use Bigin's OWN Modified_Time, not `receivedAt`/`updatedAt`. Ours get bumped
 * every time we merge or a user edits a lead, so they drift to "now" and would
 * seed the window shut, skipping exactly the tasks we're trying to recover.
 * Bigin's timestamp is the only one we never write.
 */
async function seedFromNewestTask() {
  const pick = async (field) => {
    const doc = await Task.findOne({ [field]: { $exists: true, $ne: null } }, { [field]: 1 })
      .sort({ [field]: -1 })
      .lean();
    const raw = doc && doc.body && (doc.body.Modified_Time || doc.body.Created_Time);
    const ms = raw ? new Date(raw).getTime() : NaN;
    return isNaN(ms) ? null : ms;
  };

  // Not every payload carries Modified_Time (1,244 of 1,434 do); Created_Time
  // is near-universal, so fall back to it.
  return (await pick('body.Modified_Time')) ?? (await pick('body.Created_Time'));
}

const sameTask = (a, b) =>
  ['subject', 'status', 'dueDate', 'ownerName', 'category'].every((k) => (a[k] || null) === (b[k] || null));

/**
 * The full sync's version of onlyChanged. A contact's older tasks survive only as
 * summaries in its history, without Bigin's modified time, so those are compared by
 * content. Without this every one of them would be written again on every full sync.
 *
 * A task moved to another contact in Bigin leaves an old copy with the first one, so
 * the copy that counts is the one its present contact holds. A contact holding a task
 * twice is written too: that drops the second copy (see mergeInto).
 */
async function onlyDifferent(rows) {
  const docs = await Task.find(
    {},
    { zohoId: 1, 'body.Modified_Time': 1, 'body.Who_Id.id': 1, taskHistory: 1 }
  ).lean();
  const version = new Map();
  const copies = new Map(); // of each task: under its contact, and anywhere
  const add = (key, h) => (copies.get(key) || copies.set(key, []).get(key)).push(h);
  for (const d of docs) {
    if (d.zohoId) version.set(d.zohoId, d.body && d.body.Modified_Time);
    const contact = d.body && d.body.Who_Id && d.body.Who_Id.id;
    for (const h of d.taskHistory || []) {
      if (!h.zohoId) continue;
      add(h.zohoId, h);
      if (contact) add(`${contact}:${h.zohoId}`, h);
    }
  }
  return rows.filter((t) => {
    const id = String(t.id);
    const contact = (t.Who_Id && t.Who_Id.id) || (t.Related_To && t.Related_To.id);
    const held = copies.get(contact ? `${contact}:${id}` : id) || [];
    if (held.length > 1) return true;
    if (t.Modified_Time && version.get(id) === t.Modified_Time) return false;
    return !held.length || !sameTask(held[0], taskSummary(t));
  });
}

/** Tasks we do not already hold, complete, at this exact Bigin version. */
async function onlyChanged(rows) {
  const have = await Task.find(
    { zohoId: { $in: rows.map((t) => String(t.id)) }, phoneKey: { $ne: null } },
    { zohoId: 1, 'body.Modified_Time': 1 }
  ).lean();
  const held = new Map(have.map((t) => [t.zohoId, t.body && t.body.Modified_Time]));
  return rows.filter((t) => !t.Modified_Time || held.get(String(t.id)) !== t.Modified_Time);
}

/**
 * Bring in every task modified since the cursor, then advance it. Throws on any
 * failure, leaving the cursor put so the next run retries this same window.
 *
 * `changedOnly` skips what we already hold: the Sync button's fast path. The poll
 * re-reads its whole window, which is what repairs a half-finished write.
 * `full` reads every task in Bigin and writes those that differ from ours.
 */
async function pullTasks({ changedOnly = false, full = false } = {}) {
  // Stamped before the fetch: anything modified mid-poll must survive to the next.
  const startedAt = new Date();
  const since = full ? 0 : await sinceFor('tasks', seedFromNewestTask);
  console.log(`[reconcile tasks] window ${fmtWindow(since)}`);

  let rows = await fetchTasksModifiedSince(since);
  if (full) rows = await onlyDifferent(rows);
  else if (changedOnly) rows = await onlyChanged(rows);

  let ingested = 0;
  for (const row of rows) {
    // enrich: the payload carries a contact id but not always a phone, and the
    // phone is what matches a lead to its calls. Throttled + cached in zoho.js.
    const doc = await upsertTask(row, { enrich: true });
    if (doc) ingested += 1;
  }

  // Only now is the window truly closed.
  await commit('tasks', startedAt);
  if (rows.length) console.log(`[reconcile] ${ingested} task(s) synced from Bigin`);
}

async function reconcileTasks() {
  if (running || !zoho.isConfigured()) return;
  running = true;
  try {
    await pullTasks();
  } catch (err) {
    console.warn('[reconcile tasks] failed:', err.message);
  } finally {
    running = false;
  }
}

/** For the Sync button: waits its turn after a poll already out, and throws on failure. */
async function syncTasksNow({ full = false } = {}) {
  await waitUntil(() => !running);
  running = true;
  try {
    await pullTasks({ changedOnly: true, full });
  } finally {
    running = false;
  }
}

function start() {
  if (process.env.TASK_JOBS_ENABLED === 'false') {
    console.log('Task reconcile disabled (TASK_JOBS_ENABLED=false)');
    return;
  }
  console.log(`Task jobs: tasks/${TASK_POLL_MIN}m`);

  setTimeout(reconcileTasks, 40 * 1000); // staggered against the call/deal polls
  setInterval(reconcileTasks, TASK_POLL_MIN * 60 * 1000);
}

module.exports = { start, reconcileTasks, syncTasksNow, fetchTasksModifiedSince };
