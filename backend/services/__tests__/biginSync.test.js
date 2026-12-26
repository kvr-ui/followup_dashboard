// The Sync Bigin button over real HTTP: who may press it, the lock and limits, and
// what each kind of failure says. The four pulls, the caches and the lock's collection
// are stubbed; the lock's queries are answered the way MongoDB would.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../../models/User');
const { SECRET } = require('../../middleware/auth');
const SyncLock = require('../../models/SyncLock');

const USERS = { admin1: { _id: 'admin1', role: 'admin' }, rep1: { _id: 'rep1', role: 'sales' } };
User.findById = (id) => ({ lean: () => Promise.resolve(USERS[id] || null) });

let doc = null;
const old = (a, b) => a != null && new Date(a).getTime() <= new Date(b).getTime();
SyncLock.findOneAndUpdate = async (q, { $set }) => {
  const [idle, dead] = q.$or;
  const full = Boolean(q.$and);
  const rested = full
    ? !doc || !doc.throttled || old(doc.nextAllowedAt, idle.$or[1].nextAllowedAt.$lte)
    : doc && old(doc.nextAllowedAt, idle.nextAllowedAt.$lte);
  const fullRested =
    !full || !doc || !doc.fullNextAllowedAt || old(doc.fullNextAllowedAt, q.$and[0].$or[1].fullNextAllowedAt.$lte);
  const free =
    !doc ||
    (fullRested &&
      ((doc.status !== 'running' && rested) ||
        (doc.status === 'running' && old(doc.heartbeatAt, dead.heartbeatAt.$lt))));
  if (!free) throw Object.assign(new Error('dup'), { code: 11000 });
  doc = { ...doc, _id: q._id, ...$set };
};
SyncLock.updateOne = async (q, { $set }) => {
  if (doc && doc.runId === q.runId) Object.assign(doc, $set);
};
SyncLock.findById = () => ({ lean: async () => doc && { ...doc } });

const biginSync = require('../biginSync');
const pulls = {};
let ran = [];
biginSync.PARTS.forEach((p) => {
  const [name] = p;
  p[1] = async ({ full }) => {
    ran.push(full ? `${name} (full)` : name);
    if (pulls[name]) await pulls[name]();
  };
});
let reloads = 0;
biginSync.reloadCaches = async () => {
  reloads += 1;
};
let configured = true;
biginSync.isConfigured = () => configured;

let base;
let server;
let clock = 0;
const realNow = Date.now;
const RealDate = Date;
test.before(async () => {
  console.warn = () => {};
  // `new Date()` must move with the clock too.
  global.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [RealDate.now() + clock]));
    }
    static now() {
      return realNow() + clock;
    }
  };
  const app = express();
  app.use('/api/bigin/sync', require('../../routes/biginSync'));
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}/api/bigin/sync`;
});
test.after(() => {
  global.Date = RealDate;
  server.close();
});
test.beforeEach(() => {
  doc = null;
  ran = [];
  reloads = 0;
  for (const k of Object.keys(pulls)) delete pulls[k];
});

const call = async (method, who = 'rep1', path = '') => {
  const headers = who ? { Authorization: `Bearer ${jwt.sign({ sub: who }, SECRET)}` } : {};
  const res = await fetch(base + path, { method, headers });
  return { status: res.status, body: await res.json(), retry: res.headers.get('retry-after') };
};
const full = (who = 'admin1') => call('POST', who, '/full');
const ended = async () => {
  for (let i = 0; i < 300; i++) {
    const { body } = await call('GET');
    if (!body.running) return body;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('still running');
};
const fail = (message) => async () => {
  throw new Error(message);
};

test('needs a login; reps may use it', async () => {
  assert.equal((await call('GET', null)).status, 401);
  assert.equal((await call('POST', null)).status, 401);
  assert.deepEqual((await call('GET')).body, { success: true, running: false, error: null, skipped: [], lastSyncedAt: null, lastFullAt: null });
  assert.equal((await call('POST', 'rep1')).status, 202);
  await ended();
});

test('many people pressing at once start one sync', async () => {
  let release;
  pulls.deals = () => new Promise((r) => (release = r));
  const all = await Promise.all(Array.from({ length: 10 }, () => call('POST')));
  assert.deepEqual([...new Set(all.map((r) => r.status))], [202]);
  assert.equal(all.filter((r) => r.body.state === 'started').length, 1);
  assert.equal(all.filter((r) => r.body.state === 'running').length, 9);
  release();
  const end = await ended();
  assert.equal(end.error, null);
  assert.ok(end.lastSyncedAt);
  assert.deepEqual(ran.sort(), ['calls', 'deals', 'follow-ups', 'leads']);
  assert.equal(reloads, 1, 'page caches rebuilt once, before it reports done');
});

test('once a minute; within it, the answer is "fresh" and Bigin is not asked', async () => {
  await call('POST');
  await ended();
  const at = clock;
  clock = at + 50 * 1000;
  assert.equal((await call('POST')).body.state, 'fresh');
  assert.equal(ran.length, 4);
  clock = at + 61 * 1000;
  assert.equal((await call('POST')).body.state, 'started');
  await ended();
  assert.equal(ran.length, 8);
});

test('one part failing: the rest is kept and the part is named', async () => {
  pulls.calls = fail('Failed to fetch Bigin calls');
  await call('POST');
  const end = await ended();
  assert.equal(end.error, null);
  assert.deepEqual(end.skipped, ['calls']);
  assert.equal(reloads, 1);
});

test('everything failing: an error in plain words, a short wait, then a retry', async () => {
  for (const n of ['follow-ups', 'leads', 'deals', 'calls']) pulls[n] = fail('ECONNRESET secret-host');
  await call('POST');
  const end = await ended();
  assert.equal(end.error, 'Bigin could not be read. Try again in a moment.');
  assert.equal(end.lastSyncedAt, null);
  assert.equal(reloads, 0);
  const soon = await call('POST');
  assert.equal(soon.status, 429);
  assert.match(soon.body.message, /^The last sync failed\. Try again in 1?\d seconds\.$/);
  assert.ok(Number(soon.retry) > 0);
  clock += 16 * 1000;
  for (const k of Object.keys(pulls)) delete pulls[k];
  assert.equal((await call('POST')).body.state, 'started');
  assert.equal((await ended()).error, null);
});

test('Bigin refusing requests, even on one part, pauses everybody for 5 minutes', async () => {
  pulls.deals = fail('Zoho unavailable (429) — rate-limited. Try again shortly.');
  await call('POST');
  assert.deepEqual((await ended()).skipped, ['deals']);
  const at = clock;
  const r = await call('POST', 'admin1');
  assert.equal(r.status, 429);
  assert.equal(r.body.message, 'Bigin is limiting requests right now. Try again in 5 minutes.');
  clock = at + 4 * 60 * 1000;
  assert.equal((await call('POST')).status, 429);
  clock = at + 5 * 60 * 1000 + 1000;
  delete pulls.deals;
  assert.equal((await call('POST')).body.state, 'started');
  await ended();
});

test('a server that died mid-sync: reported, then taken over; its late result is ignored', async () => {
  let release;
  pulls.deals = () => new Promise((r) => (release = r));
  await call('POST');
  const dead = doc.runId;
  clock += 61 * 1000; // no heartbeat for over a minute
  assert.match((await call('GET')).body.error, /interrupted/);
  const letGo = release;
  delete pulls.deals;
  assert.equal((await call('POST')).body.state, 'started');
  await ended();
  const good = { ...doc };
  assert.notEqual(good.runId, dead);
  letGo();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(doc, good);
});

test('another server did the sync: this one rebuilds its page caches before saying done', async () => {
  const later = new Date(Date.now() + 1000);
  doc = { _id: 'bigin', status: 'success', finishedAt: later, nextAllowedAt: later, lastSyncedAt: later, skipped: [] };
  await call('GET');
  await call('GET');
  assert.equal(reloads, 1);
});

test('full: admins only', async () => {
  assert.equal((await full(null)).status, 401);
  assert.equal((await full('rep1')).status, 403);
  assert.equal(ran.length, 0);
});

test('full: once every 30 minutes, and right after a quick one', async () => {
  await call('POST');
  await ended();
  ran = [];
  const at = clock;
  let release;
  pulls.deals = () => new Promise((r) => (release = r)); // still running when the second press lands
  const both = await Promise.all([full(), full()]);
  delete pulls.deals;
  release();
  assert.deepEqual(both.map((r) => r.body.state).sort(), ['running', 'started']);
  assert.ok((await ended()).lastFullAt);
  assert.deepEqual(ran.sort(), ['calls (full)', 'deals (full)', 'follow-ups (full)', 'leads (full)']);
  const said = async (min) => {
    clock = at + min * 60 * 1000;
    const r = await full();
    return `${r.status} ${r.body.message || r.body.state}`;
  };
  assert.match(await said(0), /^429 Full Bigin sync ran less than a minute ago/);
  assert.equal(
    await said(10),
    '429 Full Bigin sync ran 10 minutes ago. Try again in 20 minutes, or use Sync Bigin for the latest changes.'
  );
  assert.equal((await call('POST')).body.state, 'started', 'the quick one is not held back');
  await ended();
  assert.equal(await said(31), '202 started');
  await ended();
});

test('full while a quick one runs: asked to wait; quick while a full one runs: joins', async () => {
  let release;
  pulls.deals = () => new Promise((r) => (release = r));
  await call('POST');
  const r = await full();
  assert.equal(r.status, 429);
  assert.match(r.body.message, /Sync Bigin is running/);
  release();
  await ended();
  assert.equal((await full()).body.state, 'started');
  assert.equal((await call('POST')).body.state, 'running');
  release();
  await ended();
});

test('full that failed in part may be tried again after 5 minutes; a refusal by Bigin pauses it too', async () => {
  pulls.calls = fail('boom');
  await full();
  assert.deepEqual((await ended()).skipped, ['calls']);
  const at = clock;
  clock = at + 4 * 60 * 1000;
  assert.equal((await full()).status, 429);
  clock = at + 5 * 60 * 1000 + 1000;
  pulls.calls = fail('rate-limited');
  assert.equal((await full()).body.state, 'started');
  await ended();
  assert.match((await full()).body.message, /Bigin is limiting requests/);
});

test('Bigin not connected: 503, and nothing is started', async () => {
  configured = false;
  assert.equal((await call('POST')).status, 503);
  configured = true;
  assert.equal(doc, null);
});
