// The frontend drops the session on a 401, so only a bad token or a deleted
// user may answer one — never a database problem.

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const User = require('../../models/User');
const { authenticate, SECRET } = require('../auth');

async function run(token, lean) {
  User.findById = () => ({ lean });
  const out = { status: null, nexted: false };
  const res = { status: (s) => ((out.status = s), res), json: () => res };
  const req = { headers: token ? { authorization: `Bearer ${token}` } : {} };
  await authenticate(req, res, () => (out.nexted = true));
  return { ...out, user: req.user };
}

const good = jwt.sign({ sub: 'u1' }, SECRET);
const found = async () => ({ _id: 'u1' });

test('valid token: passes with the user attached', async () => {
  const r = await run(good, found);
  assert.equal(r.nexted, true);
  assert.equal(r.user._id, 'u1');
});

test('missing, bad or expired token, or deleted user: 401', async () => {
  const expired = jwt.sign({ sub: 'u1' }, SECRET, { expiresIn: -10 });
  assert.equal((await run(null, found)).status, 401);
  assert.equal((await run('junk', found)).status, 401);
  assert.equal((await run(expired, found)).status, 401);
  assert.equal((await run(good, async () => null)).status, 401);
});

test('database down: 503, not 401, and the request goes no further', async () => {
  const r = await run(good, async () => {
    throw new Error('connection timed out');
  });
  assert.equal(r.status, 503);
  assert.equal(r.nexted, false);
});
