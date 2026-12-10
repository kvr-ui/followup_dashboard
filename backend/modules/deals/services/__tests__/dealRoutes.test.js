// /api/deals over real HTTP: the real router and the real JWT auth middleware,
// with only Mongo and Bigin faked.

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const { install, query, USERS, repLead } = require('./fakeBigin');
const state = install();
const User = require('../../../../models/User');
const Deal = require('../../../calls/models/Deal');
const zoho = require('../../../../services/zoho');
const { SECRET } = require('../../../../middleware/auth');
const fieldsSvc = require('../dealFields');
const { _resetUsersForTests } = require('../dealWrite');

let users = { ...USERS };
User.findById = (id) => query(Object.values(users).find((u) => u._id === id) || null);

// The PRODUCTION app: its real middleware order, JSON parser, error handler and
// route mounting — not a mini app that could disagree with it.
const app = require('../../../../app');

let server;
let baseUrl;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test.beforeEach(() => {
  state.reset();
  users = { ...USERS };
  fieldsSvc._resetForTests();
  _resetUsersForTests();
  zoho.isConfigured = () => true;
});

const tokenFor = (u) => jwt.sign({ sub: u._id }, SECRET, { expiresIn: '1h' });

async function call(method, path, { user = USERS.rep, body, raw, token } = {}) {
  const headers = {};
  const auth = token !== undefined ? token : user && tokenFor(user);
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* express's default error page is HTML */
  }
  return { status: res.status, json };
}

const YESTERDAY = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

// ---- auth ----------------------------------------------------------------------

test('no token, a forged token, an expired token, a deleted user — all 401', async () => {
  assert.equal((await call('GET', '/api/deals/form-options', { user: null })).status, 401);
  assert.equal((await call('GET', '/api/deals/form-options', { token: jwt.sign({ sub: 'u1' }, 'wrong-secret') })).status, 401);
  const expired = jwt.sign({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
  assert.equal((await call('GET', '/api/deals/form-options', { token: expired })).status, 401);
  delete users.rep;
  assert.equal((await call('POST', '/api/deals', { user: USERS.rep, body: {} })).status, 401);
  assert.equal(state.writes.length, 0);
});

// ---- GET /form-options -----------------------------------------------------------

test('form-options: the Sale pipeline, its stages, the course list, nothing missing', async () => {
  const r = await call('GET', '/api/deals/form-options');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    success: true,
    pipeline: 'Sale',
    stages: ['New', 'Pitched', 'Closed with Sale', 'Closed without Sale'],
    courseCategories: ['F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12'],
    missing: [],
  });
});

test('form-options: a rep may read it (no admin gate)', async () => {
  assert.equal((await call('GET', '/api/deals/form-options', { user: USERS.noEmail })).status, 200);
});

test('form-options: Bigin not configured — 503 with a message', async () => {
  zoho.isConfigured = () => false;
  const r = await call('GET', '/api/deals/form-options');
  assert.equal(r.status, 503);
  assert.match(r.json.message, /not configured/);
});

test('form-options: Bigin metadata down — 503', async () => {
  state.bigin.fieldsFail = true;
  const r = await call('GET', '/api/deals/form-options');
  assert.equal(r.status, 503);
  assert.match(r.json.message, /fields down/);
});

test('form-options: Course Category missing — 200, empty list, named in `missing`', async () => {
  state.bigin.fields = state.bigin.fields.filter((f) => f.api_name !== 'Course_Category');
  const r = await call('GET', '/api/deals/form-options');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.courseCategories, []);
  assert.deepEqual(r.json.missing, ['Course Category']);
});

// ---- POST / ----------------------------------------------------------------------

test('POST: creates the deal — 201 with the Bigin id', async () => {
  repLead(state);
  const r = await call('POST', '/api/deals', {
    body: { phoneKey: '9164370691', dealName: 'Deal', stage: 'New', pitched: true, pitchedDate: YESTERDAY, courseCategory: 'FS - 10' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.success, true);
  assert.equal(r.json.zohoId, 'NEW1');
  assert.equal(state.writes.length, 1);
});

test('POST: malformed JSON — 400, nothing written', async () => {
  const r = await call('POST', '/api/deals', { raw: '{"dealName": ' });
  assert.equal(r.status, 400);
  assert.equal(state.writes.length, 0);
});

test('POST: no body / an array body — 400, never a crash', async () => {
  for (const opts of [{}, { body: [] }, { body: ['x'] }]) {
    const r = await call('POST', '/api/deals', opts);
    assert.equal(r.status, 400, `${JSON.stringify(opts)} -> ${r.status}`);
  }
  assert.equal(state.writes.length, 0);
});

test('POST: a bare JSON string / null — the app\'s recovery never routes it to a write', async () => {
  for (const raw of ['"hello"', 'null']) {
    const r = await call('POST', '/api/deals', { raw });
    assert.ok(r.status >= 400, `${raw} -> ${r.status}`);
  }
  assert.equal(state.writes.length, 0);
});

test('POST: a rep on another rep\'s lead — 403 over HTTP', async () => {
  repLead(state, { owner: 'other@focas.com' });
  const r = await call('POST', '/api/deals', { body: { phoneKey: '9164370691', dealName: 'D', stage: 'New' } });
  assert.equal(r.status, 403);
});

test('POST: an admin on the same lead — 201', async () => {
  repLead(state, { owner: 'other@focas.com' });
  const r = await call('POST', '/api/deals', { user: USERS.admin, body: { phoneKey: '9164370691', dealName: 'D', stage: 'New' } });
  assert.equal(r.status, 201);
});

test('POST: an unexpected failure (database down) — 500 with a generic message', async () => {
  repLead(state);
  const Contact = require('../../../leads/models/Contact');
  const original = Contact.find;
  Contact.find = () => {
    throw new Error('connection reset');
  };
  try {
    const r = await call('POST', '/api/deals', { body: { phoneKey: '9164370691', dealName: 'D', stage: 'New' } });
    assert.equal(r.status, 500);
    assert.equal(r.json.message, 'Failed to create the deal'); // no internals leaked
  } finally {
    Contact.find = original;
  }
});

// ---- PATCH /:zohoId --------------------------------------------------------------

test('PATCH: edits the pitch — 200', async () => {
  state.db.dealById['555'] = { ownerEmail: 'rep@focas.com', pitched: false };
  const r = await call('PATCH', '/api/deals/555', { body: { pitched: true, pitchedDate: YESTERDAY } });
  assert.equal(r.status, 200);
  assert.deepEqual(state.writes[0].record, { Pitched: true, Pitched_Date: YESTERDAY, id: '555' });
});

test('PATCH: not my deal — 403; unknown deal — 404; bad id — 400', async () => {
  state.db.dealById['555'] = { ownerEmail: 'other@focas.com' };
  assert.equal((await call('PATCH', '/api/deals/555', { body: { pitched: false } })).status, 403);
  assert.equal((await call('PATCH', '/api/deals/777', { body: { pitched: false } })).status, 404);
  assert.equal((await call('PATCH', '/api/deals/abc', { body: { pitched: false } })).status, 400);
  assert.equal(state.writes.length, 0);
});

test('PATCH: no body — 400', async () => {
  state.db.dealById['555'] = { ownerEmail: 'rep@focas.com' };
  assert.equal((await call('PATCH', '/api/deals/555')).status, 400);
});

test('PATCH: an unexpected failure — 500, generic message', async () => {
  const original = Deal.findOne;
  Deal.findOne = () => {
    throw new Error('boom');
  };
  try {
    const r = await call('PATCH', '/api/deals/555', { body: { pitched: false } });
    assert.equal(r.status, 500);
    assert.equal(r.json.message, 'Failed to update the deal');
  } finally {
    Deal.findOne = original;
  }
});

test('unknown sub-routes are not handled here', async () => {
  assert.equal((await call('DELETE', '/api/deals/555')).status, 404);
  assert.equal((await call('PUT', '/api/deals/555', { body: {} })).status, 404);
});
