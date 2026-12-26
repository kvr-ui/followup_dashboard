// One copy of each follow-up per contact, however its saves collide.
const test = require('node:test');
const assert = require('node:assert/strict');

const Task = require('../../models/Task');
require('../../modules/ads/services/leadLinker').linkTask = async () => null;
const { upsertTask } = require('../taskStore');

test('a second copy of the same follow-up is dropped, others are kept', async () => {
  const doc = new Task({
    zohoId: 'newest',
    body: { id: 'newest', Created_Time: '2026-12-20T10:00:00+05:30', Who_Id: { id: 'c' } },
    taskHistory: [
      { zohoId: 'twice', status: 'Completed' },
      { zohoId: 'other', status: 'Open' },
      { zohoId: 'twice', status: 'In Progress' },
      { zohoId: null, status: 'Open' },
    ],
  });
  doc.save = async () => doc;
  Task.findOne = async () => doc;
  await upsertTask({
    id: 'twice',
    Status: 'Completed',
    Created_Time: '2026-12-10T10:00:00+05:30',
    Who_Id: { id: 'c' },
  });
  assert.deepEqual(
    doc.taskHistory.map((h) => [h.zohoId, h.status]),
    [['twice', 'Completed'], ['other', 'Open'], [null, 'Open']]
  );
  assert.equal(doc.zohoId, 'newest');
});

test('a save that collides reads again and merges into what the other wrote', async () => {
  const make = (taskHistory) =>
    new Task({ zohoId: 'n', body: { id: 'n', Created_Time: '2026-12-20T10:00:00+05:30', Who_Id: { id: 'c' } }, taskHistory });
  const stale = make([]);
  stale.save = async () => {
    throw Object.assign(new Error('changed'), { name: 'VersionError' });
  };
  const fresh = make([{ zohoId: 't', status: 'Open' }]);
  fresh.save = async () => fresh;
  const reads = [stale, fresh];
  Task.findOne = async () => reads.shift();
  const saved = await upsertTask({ id: 't', Status: 'Completed', Who_Id: { id: 'c' } });
  assert.equal(saved, fresh);
  assert.deepEqual(fresh.taskHistory.map((h) => [h.zohoId, h.status]), [['t', 'Completed']]);
});

test('any other save error is passed on at once', async () => {
  let reads = 0;
  const doc = new Task({ body: { Who_Id: { id: 'c' } }, taskHistory: [] });
  doc.save = async () => {
    throw new Error('database down');
  };
  Task.findOne = async () => ((reads += 1), doc);
  await assert.rejects(upsertTask({ id: 't', Who_Id: { id: 'c' } }), /database down/);
  assert.equal(reads, 1);
});
