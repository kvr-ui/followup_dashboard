// The frequent lead poll: history rows only when the outcome changes.
const test = require('node:test');
const assert = require('node:assert/strict');

const syncLeads = require('../syncLeads');
const AdSyncRun = require('../../models/AdSyncRun');

let behaviour = async () => 0;
let options = null;
syncLeads.syncAllLeads = (o) => {
  options = o;
  return behaviour();
};
const rows = [];
AdSyncRun.create = async (row) => rows.push(row);

const { runLeadPoll } = require('../scheduler');
const { LeadService } = require('../../meta/leads/LeadService');

test('a failure is recorded once, then its recovery; quiet successes are not', async (t) => {
  t.mock.method(console, 'warn', () => {});
  await runLeadPoll();
  assert.equal(rows.length, 0);
  assert.ok(Math.abs(Date.now() - options.sinceMs - 2 * 86400000) < 5000);

  behaviour = async () => {
    throw new Error('no forms');
  };
  await runLeadPoll();
  await runLeadPoll();
  assert.deepEqual(rows.map((r) => [r.resource, r.status, r.error]), [['leads', 'error', 'no forms']]);

  behaviour = async () => 3;
  await runLeadPoll();
  await runLeadPoll();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].status, 'success');
  assert.equal(rows[1].recordsUpserted, 3);
});

test('LeadService filters by submission time only when asked', async () => {
  const calls = [];
  const svc = new LeadService({ getEdge: async (path, params) => calls.push(params) && [] });
  await svc.getLeads('f1', { sinceMs: 1700000000999 });
  await svc.getLeads('f1');
  assert.deepEqual(JSON.parse(calls[0].filtering), [
    { field: 'time_created', operator: 'GREATER_THAN', value: 1700000000 },
  ]);
  assert.equal(calls[1].filtering, undefined);
});
