// The Sync button end to end over real HTTP: the real routes, run control and
// insight writes, with Meta and the database stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.META_ACCESS_TOKEN = 'TOKEN';
process.env.META_AD_ACCOUNT_ID = '111';

const User = require('../../../../models/User');
const { SECRET } = require('../../../../middleware/auth');
const { MetaRateLimitError } = require('../../meta');
const AdSyncRun = require('../../models/AdSyncRun');
const MetaInsight = require('../../models/MetaInsight');
const meta = require('../../services/metaClient');
const googleAds = require('../../services/googleAds');
const helpers = require('../../services/syncHelpers');
const cplCache = require('../../services/cplCache');

const USERS = { admin1: { _id: 'admin1', role: 'admin' }, rep1: { _id: 'rep1', role: 'sales' } };
User.findById = (id) => ({ lean: () => Promise.resolve(USERS[id] || null) });

const runs = [];
AdSyncRun.create = async (row) => {
  const run = { _id: runs.length, startedAt: new Date(Date.now()), ...row };
  runs.push(run);
  return run;
};
AdSyncRun.findByIdAndUpdate = async (id, set) =>
  Object.assign(runs[id], set, { finishedAt: new Date(Date.now()) });
// The three queries the module makes, answered from `runs`.
const matches = (r, q) =>
  (!q.resource || (q.resource.$in ? q.resource.$in.includes(r.resource) : r.resource === q.resource)) &&
  (!q.status || r.status === q.status) &&
  (!q.rateLimited || r.rateLimited === true) &&
  (!q.finishedAt || r.finishedAt > q.finishedAt.$gt);
AdSyncRun.findOne = (q) => ({
  sort: () => ({ lean: async () => [...runs].reverse().find((r) => matches(r, q)) || null }),
});

const written = [];
MetaInsight.bulkWrite = async (ops) => written.push(...ops.map((o) => o.updateOne.update.$set));
MetaInsight.deleteMany = async () => ({});
helpers.loadKnownIds = async () => new Set(['c1']);
cplCache.rebuild = async () => {};
let googleResets = 0;
googleAds.resetCache = () => (googleResets += 1);

const stage = { campaigns: async () => 1, leads: async () => 2, creatives: async () => 0 };
require('../../services/syncCampaigns').syncCampaigns = () => stage.campaigns();
require('../../services/syncCreatives').syncCreatives = () => stage.creatives();
require('../../services/syncAdsets').syncAdsets = async () => 1;
require('../../services/syncAds').syncAds = async () => 1;
require('../../services/syncLeads').syncAllLeads = () => stage.leads();

const asked = [];
let insights = async () => [{ campaignId: 'c1', accountId: '111', dateStart: '2026-12-25', dateStop: '2026-12-25', spend: 5 }];
meta.getInsights = (q) => {
  asked.push(q);
  return insights(q);
};

const { syncAll, quickRange } = require('../../services/syncAll');
const router = require('../ads');

let base;
let server;
test.before(async () => {
  console.warn = () => {};
  console.error = () => {};
  const app = express();
  app.use('/api/ads', express.json(), router);
  await new Promise((resolve) => (server = app.listen(0, resolve)));
  base = `http://127.0.0.1:${server.address().port}/api/ads/sync/now`;
});
test.after(() => server.close());

const call = async (method, who = 'admin1', url = base) => {
  const headers = who ? { Authorization: `Bearer ${jwt.sign({ sub: who }, SECRET)}` } : {};
  const res = await fetch(url, { method, headers });
  return { status: res.status, body: await res.json() };
};
const fullSync = (who) => call('POST', who, base.replace('/now', ''));
const ended = async () => {
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET');
    if (!body.running) return body;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('still running');
};
// Each test starts more than a minute after the last one.
let clock = 0;
const realNow = Date.now;
test.beforeEach(() => {
  clock += 10 * 60 * 1000;
  Date.now = () => realNow() + clock;
  asked.length = 0;
  written.length = 0;
});
test.after(() => (Date.now = realNow));

test('admins only', async () => {
  for (const method of ['GET', 'POST']) {
    assert.equal((await call(method, null)).status, 401);
    assert.equal((await call(method, 'rep1')).status, 403);
  }
  assert.equal(asked.length, 0);
});

test('one press: one request per level, split by day; a second press joins, a third is fresh', async () => {
  let release;
  stage.campaigns = () => new Promise((r) => (release = r));
  const resets = googleResets;
  assert.deepEqual((await call('POST')).body, { success: true, state: 'started' });
  assert.equal((await call('POST')).body.state, 'running');
  assert.equal((await call('GET')).body.running, true);
  release(1);
  const end = await ended();
  assert.equal(end.error, null);
  assert.deepEqual(end.skipped, []);
  assert.ok(end.lastSyncedAt);
  assert.deepEqual(asked.map((q) => [q.level, q.timeIncrement]), [['account', 1], ['campaign', 1], ['ad', 1]]);
  assert.deepEqual({ from: asked[0].from, to: asked[0].to }, quickRange());
  assert.equal(written.find((w) => w.level === 'account').spend, 5);
  assert.equal((await call('POST')).body.state, 'fresh');
  assert.equal(asked.length, 3);
  assert.equal(googleResets, resets + 1);
  stage.campaigns = async () => 1;
});

test('leads or per-ad spend failing is reported, not fatal', async () => {
  stage.leads = async () => {
    throw new Error('no forms');
  };
  await call('POST');
  const end = await ended();
  assert.equal(end.error, null);
  assert.deepEqual(end.skipped, ['new leads']);
  stage.leads = async () => 2;
});

test('account spend failing is an error, and can be retried at once', async () => {
  const ok = insights;
  insights = async (q) => {
    if (q.level === 'account') throw new Error('token expired');
    return [];
  };
  await call('POST');
  assert.equal((await ended()).error, 'token expired');
  insights = ok;
  assert.equal((await call('POST')).body.state, 'started');
  assert.equal((await ended()).error, null);
});

test('a throttle by Meta pauses the button, without asking Meta again', async () => {
  stage.campaigns = async () => {
    throw new MetaRateLimitError('too many calls', { httpStatus: 400 });
  };
  await call('POST');
  assert.match((await ended()).error, /limiting requests/);
  const before = runs.length;
  assert.equal((await call('POST')).status, 429);
  // The full sync pauses with it, and the pause ends by itself.
  const refused = await fullSync();
  assert.equal(refused.status, 429);
  assert.match(refused.body.message, /Meta is limiting requests right now\. Try again in 5 minutes\./);
  assert.equal(runs.length, before);
  stage.campaigns = async () => 1;
  clock += 6 * 60 * 1000;
  assert.equal((await call('POST')).body.state, 'started');
  await ended();
});

test('the daily full sync waits for a quick one instead of losing its turn', async () => {
  let release;
  stage.campaigns = () => new Promise((r) => (release = r));
  await call('POST');
  const full = syncAll();
  await assert.rejects(() => syncAll(), /already in progress/);
  assert.ok(!runs.some((r) => r.resource === 'all'));
  stage.campaigns = async () => 1;
  release(1);
  await full;
  assert.equal(runs.find((r) => r.resource === 'all').status, 'success');
  assert.equal((await ended()).running, false);
});

test('a full sync by hand: once every 30 minutes, whatever server or attempt came before', async () => {
  runs.length = 0;
  assert.equal((await fullSync('rep1')).status, 403);
  // Two clicks at once start one run.
  let release;
  stage.campaigns = () => new Promise((r) => (release = r));
  const both = await Promise.all([fullSync(), fullSync()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  stage.campaigns = async () => 1;
  release(1);
  await ended();
  assert.equal(runs.filter((r) => r.resource === 'all').length, 1);

  const start = clock;
  const said = async (mins) => {
    clock = start + mins * 60 * 1000;
    const r = await fullSync();
    return `${r.status} ${r.body.message}`;
  };
  assert.match(await said(0), /^429 Full sync ran less than a minute ago\. Try again in 30 minutes, or/);
  assert.equal(
    await said(10),
    "429 Full sync ran 10 minutes ago. Try again in 20 minutes, or use Sync Meta for today's figures."
  );
  assert.match(await said(1), /ran 1 minute ago\. Try again in 29 minutes/);
  // Rows another server wrote: one still running, one failed.
  runs.push({ resource: 'all', status: 'running', startedAt: new Date(Date.now()) });
  assert.match(await said(3), /^429 Full sync started 2 minutes ago/);
  runs.at(-1).status = 'error';
  assert.match(await said(4), /^429 Full sync failed 3 minutes ago/);
  // Sync itself is not held back by a recent full sync.
  assert.equal((await call('POST')).body.state, 'started');
  await ended();
  assert.match(await said(31), /^202 /);
  await ended();
});

test('quickRange: this month, but never less than 7 days', () => {
  assert.deepEqual(quickRange(Date.parse('2026-12-25T06:00:00Z')), { from: '2026-12-01', to: '2026-12-25' });
  // 1 January in India while it is still 31 December in UTC.
  assert.deepEqual(quickRange(Date.parse('2026-12-31T20:00:00Z')), { from: '2026-12-26', to: '2027-01-01' });
});
