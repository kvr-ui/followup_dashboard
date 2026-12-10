// zoho.createRecord / updateRecord against a faked HTTP layer: what goes on the
// wire, and how every shape of Bigin answer is read. Runs in its own process
// (node --test), so the env set here is what services/zoho.js sees at load.

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.ZOHO_CLIENT_ID = 'id';
process.env.ZOHO_CLIENT_SECRET = 'secret';
process.env.ZOHO_REFRESH_TOKEN = 'refresh';
process.env.ZOHO_PRODUCT = 'bigin';
process.env.ZOHO_REGION = 'in';

const sent = [];
let answer; // (req) => { status, body }

global.fetch = async (url, opts = {}) => {
  if (url.includes('/oauth/v2/token')) {
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3600 }) };
  }
  const req = { url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers };
  sent.push(req);
  const { status, body } = answer(req, sent.length);
  return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
};

const zoho = require('../../../../services/zoho');

test.beforeEach(() => {
  sent.length = 0;
});

test('create: POSTs one record to the Bigin v1 Deals endpoint with the OAuth token', async () => {
  answer = () => ({ status: 201, body: { data: [{ code: 'SUCCESS', details: { id: '999' } }] } });
  const r = await zoho.createRecord('Deals', { Deal_Name: 'X' });
  assert.deepEqual(r, { ok: true, id: '999' });
  assert.equal(sent[0].url, 'https://www.zohoapis.in/bigin/v1/Deals');
  assert.equal(sent[0].method, 'POST');
  assert.deepEqual(sent[0].body, { data: [{ Deal_Name: 'X' }] });
  assert.equal(sent[0].headers.Authorization, 'Zoho-oauthtoken tok');
});

test('update: PUTs with the id — the path id wins over an id smuggled into the fields', async () => {
  answer = () => ({ status: 200, body: { data: [{ code: 'SUCCESS', details: { id: '123' } }] } });
  const r = await zoho.updateRecord('Deals', '123', { Pitched: true, id: '666' });
  assert.equal(r.ok, true);
  assert.equal(sent[0].method, 'PUT');
  assert.deepEqual(sent[0].body.data[0], { Pitched: true, id: '123' });
});

test('2xx but the row says INVALID_DATA — a failure, naming the field', async () => {
  answer = () => ({
    status: 202,
    body: { data: [{ code: 'INVALID_DATA', message: 'invalid data', details: { api_name: 'Course_Category' } }] },
  });
  const r = await zoho.createRecord('Deals', {});
  assert.deepEqual(r, { ok: false, error: 'invalid data — Course_Category' });
});

test('HTTP 400 with the reason only per row — the row\'s reason, not "Zoho API error (400)"', async () => {
  answer = () => ({
    status: 400,
    body: { data: [{ code: 'MANDATORY_NOT_FOUND', message: 'required field not found', details: { api_name: 'Stage' } }] },
  });
  const r = await zoho.createRecord('Deals', {});
  assert.deepEqual(r, { ok: false, error: 'required field not found — Stage' });
});

test('HTTP 401 with a top-level message (token lacks scope) — that message', async () => {
  answer = () => ({ status: 401, body: { code: 'OAUTH_SCOPE_MISMATCH', message: 'invalid oauth scope to access this URL' } });
  const r = await zoho.createRecord('Deals', {});
  assert.deepEqual(r, { ok: false, error: 'invalid oauth scope to access this URL' });
});

test('a row with only a code — the code', async () => {
  answer = () => ({ status: 200, body: { data: [{ code: 'DUPLICATE_DATA' }] } });
  assert.deepEqual(await zoho.createRecord('Deals', {}), { ok: false, error: 'DUPLICATE_DATA' });
});

test('an empty 2xx body — a failure, never a fake success', async () => {
  answer = () => ({ status: 200, body: '' });
  const r = await zoho.createRecord('Deals', {});
  assert.equal(r.ok, false);
});

test('429 rate limit — retried, then succeeds', async () => {
  answer = (req, n) =>
    n === 1
      ? { status: 429, body: { code: 'TOO_MANY_REQUESTS', message: 'slow down' } }
      : { status: 201, body: { data: [{ code: 'SUCCESS', details: { id: '42' } }] } };
  const r = await zoho.createRecord('Deals', {});
  assert.deepEqual(r, { ok: true, id: '42' });
  assert.equal(sent.length, 2);
});
