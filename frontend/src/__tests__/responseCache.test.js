import test from 'node:test';
import assert from 'node:assert/strict';
import { createResponseCache } from '../responseCache.js';
import { createLatestRunner, createLoadTracker } from '../loadTracker.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  let clock = 0;
  const cache = createResponseCache({ maxAge: 1000, max: 3, now: () => clock });
  const sent = []; // { path, ok, fail } per real request
  const api = (path) =>
    cache.get(path, () => new Promise((ok, fail) => sent.push({ path, ok, fail: (m) => fail(new Error(m)) })));
  const toasts = [];
  const toast = {
    loading: () => 1,
    dismiss: () => {},
    success: () => toasts.push('updated'),
    error: (m) => toasts.push(m),
  };
  const view = () => {
    const s = { data: null, error: '', loading: false, failed: false };
    const runner = createLatestRunner(
      createLoadTracker(toast),
      { setLoading: (v) => (s.loading = v), setFailed: (v) => (s.failed = v) },
      cache
    );
    return { s, load: (f) => runner.run(f, (d) => (s.data = d), (e) => (s.error = e)), cancel: runner.cancel };
  };
  return { cache, api, sent, toasts, view, tick: (ms) => (clock += ms) };
}

/** Load `path` in a fresh view and answer it, so it is stored. */
async function seed(t, path, answer) {
  const v = t.view();
  const p = v.load(() => t.api(path));
  t.sent.at(-1).ok(answer);
  await p;
  v.cancel();
}

test('coming back to a page: old figures at once, no loading state, then the new ones', async () => {
  const t = setup();
  await seed(t, '/a', 'old');
  const v = t.view();
  const p = v.load(() => t.api('/a'));
  await settle();
  assert.deepEqual(v.s, { data: 'old', error: '', loading: false, failed: false });
  assert.equal(t.sent.length, 2); // still refreshed from the server
  t.sent[1].ok('new');
  await p;
  assert.equal(v.s.data, 'new');
  assert.deepEqual(t.toasts, []);
});

test('Refresh on what is already shown loads visibly', async () => {
  const t = setup();
  const v = t.view();
  const p = v.load(() => t.api('/a'));
  t.sent[0].ok(1);
  await p;
  v.load(() => t.api('/a'));
  await settle();
  assert.equal(v.s.loading, true);
});

test('too old, or never seen: a normal load', async () => {
  const t = setup();
  await seed(t, '/a', 'old');
  t.tick(1001);
  const v = t.view();
  v.load(() => t.api('/a'));
  await settle();
  assert.equal(v.s.loading, true);
  assert.equal(v.s.data, null);
});

test('several requests: used only when every one is stored, even if a miss is caught', async () => {
  const t = setup();
  await seed(t, '/a', 'A');
  const v = t.view();
  const both = () => Promise.all([t.api('/a'), t.api('/b').catch(() => null)]);
  v.load(both);
  await settle();
  assert.equal(v.s.data, null);
  assert.equal(v.s.loading, true);
});

test('a quiet refresh that fails keeps the figures and says so', async () => {
  const t = setup();
  await seed(t, '/a', 'old');
  const v = t.view();
  const p = v.load(() => t.api('/a'));
  await settle();
  t.sent[1].fail('boom');
  await p;
  assert.equal(v.s.data, 'old');
  assert.equal(v.s.failed, false);
  assert.match(v.s.error, /Could not refresh: boom/);
});

test('switching to a stored filter ends the visible load of the previous one', async () => {
  const t = setup();
  await seed(t, '/a', 'A');
  const v = t.view();
  const slow = v.load(() => t.api('/slow'));
  assert.equal(v.s.loading, true);
  v.load(() => t.api('/a'));
  await settle();
  assert.equal(v.s.loading, false);
  t.sent.find((r) => r.path === '/slow').ok('SLOW');
  await slow;
  assert.equal(v.s.data, 'A');
});

test('clear (logout, a write) drops everything, including answers still on their way', async () => {
  const t = setup();
  await seed(t, '/a', 'old');
  const late = t.cache.record(() => t.api('/late'));
  t.cache.clear();
  t.sent.at(-1).ok('late');
  await late;
  assert.equal(t.cache.peek(() => t.api('/a')).data, null);
  assert.equal(t.cache.peek(() => t.api('/late')).data, null);
});

test('holds a bounded number of answers, dropping the oldest', async () => {
  const t = setup();
  for (const p of ['/1', '/2', '/3', '/4']) await seed(t, p, p);
  assert.equal(t.cache.peek(() => t.api('/1')).data, null);
  assert.ok(t.cache.peek(() => t.api('/4')).data);
});
