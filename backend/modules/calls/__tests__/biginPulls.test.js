// What the Sync button adds to the polls: skip what is already held, write the newest
// change last, wait for a poll already out, and leave the cursor put on failure.
const test = require('node:test');
const assert = require('node:assert/strict');

const Deal = require('../models/Deal');
const Task = require('../../../models/Task');
const zoho = require('../../../services/zoho');
const lookback = require('../../../services/lookback');
const dealStore = require('../services/dealStore');
const taskStore = require('../../../services/taskStore');
const dealPrune = require('../../deals/services/dealPrune');

const lean = (rows) => ({ lean: async () => rows });
const commits = [];
lookback.sinceFor = async () => 1000;
lookback.commit = async (job) => commits.push(job);
zoho.isConfigured = () => true;
let rows = [];
let fetchDeals = async () => rows;
dealStore.fetchDealsModifiedSince = () => fetchDeals();
const written = [];
dealStore.upsertDeal = async (d) => (written.push(d.id), { tagged: 0 });
taskStore.upsertTask = async (t) => (written.push(t.id), t);
let prunes = 0;
dealPrune.pruneDeletedDeals = async () => ((prunes += 1), { skipped: true });
zoho.apiGet = async () => ({ ok: true, json: { data: rows, info: {} } });

const pitchSync = require('../../deals/services/pitchSync');
const pitchRows = [];
pitchSync.syncPitchFields = async ({ rows: r }) => (pitchRows.push(r.length), {});
const contactPrune = require('../../leads/services/contactPrune');
const contactStore = require('../../leads/services/contactStore');
const Contact = require('../../leads/models/Contact');
let contactPrunes = 0;
contactPrune.pruneDeletedContacts = async () => ((contactPrunes += 1), { deleted: 0 });
let contactsSince = null;
contactStore.fetchContactsModifiedSince = async (since) => ((contactsSince = since), []);
Contact.find = () => lean([]);

const scheduler = require('../services/scheduler');
const { syncTasksNow } = require('../../../services/taskSync');

test.beforeEach(() => {
  written.length = 0;
  commits.length = 0;
  console.log = () => {};
  console.warn = () => {};
});

const T = (n) => `2026-12-2${n}T10:00:00+05:30`;

test('deals: held ones are skipped, the rest go in oldest first', async () => {
  rows = [
    { id: 'new', Modified_Time: T(5) },
    { id: 'same', Modified_Time: T(4) },
    { id: 'edited', Modified_Time: T(3) },
    { id: 'undated' },
  ];
  Deal.find = () =>
    lean([
      { zohoId: 'same', modifiedTime: new Date(T(4)) },
      { zohoId: 'edited', modifiedTime: new Date(T(1)) },
    ]);
  await scheduler.syncDealsNow();
  assert.deepEqual(written, ['undated', 'edited', 'new']);
  assert.deepEqual(commits, ['deals']);
  assert.equal(prunes, 1);
  // The poll still re-reads its whole window.
  written.length = 0;
  await scheduler.reconcileDeals();
  assert.deepEqual(written, ['undated', 'edited', 'same', 'new']);
});

test('tasks: held ones are skipped', async () => {
  rows = [{ id: '1', Modified_Time: T(5) }, { id: '2', Modified_Time: T(4) }];
  let query;
  Task.find = (q) => ((query = q), lean([{ zohoId: '2', body: { Modified_Time: T(4) } }]));
  await syncTasksNow();
  assert.deepEqual(written, ['1']);
  assert.deepEqual(query.phoneKey, { $ne: null }, 'one stored without its phone is fetched again');
  assert.deepEqual(commits, ['tasks']);
});

test('full, deals: fixes what drifted, adds what is missing, not deals without a contact', async () => {
  const C = { Contact_Name: { id: 'c' } };
  rows = [
    { id: 'same', Modified_Time: T(5), Stage: 'New', Amount: 5, ...C },
    { id: 'drifted', Modified_Time: T(4), Stage: 'Won', Amount: 5, ...C },
    { id: 'noDate', Modified_Time: T(4), Stage: 'Won', Amount: 5, Closing_Date: '2026-07-09', ...C },
    { id: 'missing', Modified_Time: T(3), ...C },
    { id: 'nobody', Modified_Time: T(2) },
  ];
  Deal.find = () =>
    lean([
      { zohoId: 'same', modifiedTime: new Date(T(5)), stage: 'New', amount: 5 },
      { zohoId: 'drifted', modifiedTime: new Date(T(4)), stage: 'New', amount: 5 },
      { zohoId: 'noDate', modifiedTime: new Date(T(4)), stage: 'Won', amount: 5, closingDate: null },
    ]);
  await scheduler.syncDealsNow({ full: true });
  assert.deepEqual(written, ['missing', 'noDate', 'drifted']);
  assert.deepEqual(pitchRows, [5], 'pitches are checked on the list already read');
});

test('full, tasks: an older task kept only in the history is compared by content', async () => {
  const t = (id, Status) => ({ id, Status, Subject: 'Call', Modified_Time: T(3) });
  rows = [t('current', 'Open'), t('older', 'Completed'), t('olderChanged', 'Completed'), t('unknown', 'Open')];
  Task.find = () =>
    lean([
      {
        zohoId: 'current',
        body: { Modified_Time: T(3) },
        taskHistory: [
          { zohoId: 'older', status: 'Completed', subject: 'Call' },
          { zohoId: 'olderChanged', status: 'Open', subject: 'Call' },
        ],
      },
    ]);
  await syncTasksNow({ full: true });
  assert.deepEqual(written, ['olderChanged', 'unknown']);
});

test('full, tasks: one moved to another contact is compared with the new contact\'s copy', async () => {
  const doc = (who, status) => ({
    zohoId: `newest-${who}`,
    body: { Modified_Time: T(5), Who_Id: { id: who } },
    taskHistory: [{ zohoId: 'moved', status, subject: 'Call' }],
  });
  rows = [{ id: 'moved', Status: 'Completed', Subject: 'Call', Modified_Time: T(3), Related_To: { id: 'new' } }];
  Task.find = () => lean([doc('new', 'Completed'), doc('old', 'Open')]);
  await syncTasksNow({ full: true });
  assert.deepEqual(written, []);
  Task.find = () => lean([doc('new', 'Open'), doc('old', 'Completed')]);
  await syncTasksNow({ full: true });
  assert.deepEqual(written, ['moved']);
});

test('full, tasks: one its contact holds twice is written, to drop the second copy', async () => {
  const h = (status) => ({ zohoId: 'twice', status, subject: 'Call' });
  rows = [{ id: 'twice', Status: 'Completed', Subject: 'Call', Modified_Time: T(3), Related_To: { id: 'c' } }];
  Task.find = () => lean([{ zohoId: 'x', body: { Who_Id: { id: 'c' } }, taskHistory: [h('Completed'), h('Open')] }]);
  await syncTasksNow({ full: true });
  assert.deepEqual(written, ['twice']);
});

test('full, leads: reads them all and drops the deleted; a quick one does neither', async () => {
  await scheduler.syncContactsNow();
  assert.deepEqual([contactsSince, contactPrunes], [1000, 0]);
  await scheduler.syncContactsNow({ full: true });
  assert.deepEqual([contactsSince, contactPrunes], [0, 1]);
});

test('a failed read throws, leaves the cursor, and frees the lock', async () => {
  fetchDeals = async () => {
    throw new Error('Bigin down');
  };
  await assert.rejects(() => scheduler.syncDealsNow(), /Bigin down/);
  assert.deepEqual(commits, []);
  await scheduler.reconcileDeals(); // the poll swallows it
  fetchDeals = async () => rows;
  Deal.find = () => lean([]);
  await scheduler.syncDealsNow();
  assert.deepEqual(commits, ['deals']);
});

test('pressed during a poll: waits for it, then reads Bigin again', async () => {
  let release;
  let reads = 0;
  fetchDeals = async () => {
    reads += 1;
    if (reads === 1) await new Promise((r) => (release = r));
    return [];
  };
  const poll = scheduler.reconcileDeals();
  const button = scheduler.syncDealsNow();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(reads, 1);
  release();
  await Promise.all([poll, button]);
  assert.equal(reads, 2);
});
