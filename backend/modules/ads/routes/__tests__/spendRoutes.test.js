// The two Budget & Spend endpoints over real HTTP, through the real auth
// middleware: who may call them, how bad input is answered, and that a failure
// never leaks its message. The data layer (User, spendOverview) is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../../../../models/User');
const { SECRET } = require('../../../../middleware/auth');
const spendOverview = require('../../services/spendOverview');
const googleAds = require('../../services/googleAds');

const USERS = {
  admin1: { _id: 'admin1', role: 'admin', email: 'admin@focasedu.com' },
  rep1: { _id: 'rep1', role: 'sales', email: 'rep@focasedu.com', ownerEmail: 'rep@focasedu.com' },
};
User.findById = (id) => ({ lean: () => Promise.resolve(USERS[id] || null) });

let monthsAsked = null;
let failWith = null;
spendOverview.runningCampaigns = async () => {
  if (failWith) throw new Error(failWith);
  return { campaigns: [], totals: { count: 0 } };
};
spendOverview.monthlySpend = async (m) => {
  if (failWith) throw new Error(failWith);
  monthsAsked = m;
  return { months: [], lastMonth: null };
};

let googleMonths = null;
googleAds.overview = async (m) => {
  if (failWith) throw new Error(failWith);
  googleMonths = m;
  return { configured: false, missing: ['GOOGLE_ADS_REFRESH_TOKEN'] };
};

const router = require('../ads');

let base;
let server;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/ads', router);
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

const token = (sub) => jwt.sign({ sub }, SECRET, { expiresIn: '5m' });
const get = async (path, who) => {
  const headers = who ? { Authorization: `Bearer ${who === 'expired' ? jwt.sign({ sub: 'admin1', exp: 1 }, SECRET) : token(who)}` } : {};
  const res = await fetch(base + path, { headers });
  return { status: res.status, body: await res.json() };
};
const quiet = async (fn) => {
  const e = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = e;
  }
};

for (const path of ['/api/ads/running-campaigns', '/api/ads/monthly-spend', '/api/ads/google-spend']) {
  test(`${path}: no token 401, expired token 401, unknown user 401, rep 403, admin 200`, async () => {
    failWith = null;
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, 'expired')).status, 401);
    assert.equal((await get(path, 'ghost')).status, 401);
    const rep = await get(path, 'rep1');
    assert.equal(rep.status, 403);
    assert.equal(rep.body.data, undefined, 'a rep gets no data at all');
    const admin = await get(path, 'admin1');
    assert.equal(admin.status, 200);
    assert.equal(admin.body.success, true);
  });

  test(`${path}: a failure is a 500 that does not leak the error`, async () => {
    failWith = 'mongo password is hunter2';
    const r = await quiet(() => get(path, 'admin1'));
    failWith = null;
    assert.equal(r.status, 500);
    assert.ok(!JSON.stringify(r.body).includes('hunter2'));
  });
}

test('monthly-spend: months defaults to 6 and accepts 1..24', async () => {
  await get('/api/ads/monthly-spend', 'admin1');
  assert.equal(monthsAsked, 6);
  for (const m of [1, 12, 24]) {
    assert.equal((await get(`/api/ads/monthly-spend?months=${m}`, 'admin1')).status, 200);
    assert.equal(monthsAsked, m);
  }
});

test('monthly-spend: bad month counts are a 400, never a query', async () => {
  for (const bad of ['0', '25', '-1', '2.5', 'abc', '', '1e3', '6;drop']) {
    monthsAsked = 'untouched';
    const r = await get(`/api/ads/monthly-spend?months=${encodeURIComponent(bad)}`, 'admin1');
    assert.equal(r.status, 400, `months=${bad}`);
    assert.equal(monthsAsked, 'untouched', `months=${bad} must not reach the service`);
  }
});

test('running-campaigns returns budget units so the UI knows budgets are paise', async () => {
  const r = await get('/api/ads/running-campaigns', 'admin1');
  assert.equal(r.body.units.dailyBudget, 'paise');
  assert.equal(r.body.units.lifetimeBudget, 'paise');
  assert.equal(r.body.units.spend, 'rupees');
});

test('google-spend: months defaults to 6, validated like monthly-spend, passes the service answer through', async () => {
  failWith = null;
  const r = await get('/api/ads/google-spend', 'admin1');
  assert.equal(googleMonths, 6);
  assert.deepEqual(r.body.data, { configured: false, missing: ['GOOGLE_ADS_REFRESH_TOKEN'] });
  assert.equal((await get('/api/ads/google-spend?months=24', 'admin1')).status, 200);
  assert.equal(googleMonths, 24);
  for (const bad of ['0', '25', '2.5', 'abc', '6;drop']) {
    googleMonths = 'untouched';
    const b = await get(`/api/ads/google-spend?months=${encodeURIComponent(bad)}`, 'admin1');
    assert.equal(b.status, 400, `months=${bad}`);
    assert.equal(googleMonths, 'untouched');
  }
});
