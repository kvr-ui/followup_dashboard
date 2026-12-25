import test from 'node:test';
import assert from 'node:assert/strict';
import { createLatestRunner, createLoadTracker } from '../loadTracker.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
function setup() {
  const log = [];
  let id = 0;
  const toast = {
    loading: () => (log.push('loading'), ++id),
    dismiss: () => log.push('dismiss'),
    success: () => log.push('updated'),
    error: (m) => log.push(m),
  };
  const tracker = createLoadTracker(toast, { showAfter: 10 });
  const view = () => {
    const s = { data: 'old', error: '', loading: false, failed: false };
    const runner = createLatestRunner(tracker, {
      setLoading: (v) => (s.loading = v),
      setFailed: (v) => (s.failed = v),
    });
    const run = (p) => runner.run(() => p, (d) => (s.data = d), (e) => (s.error = e));
    return { s, run, cancel: runner.cancel };
  };
  return { log, view };
}

test('slow load shows the toast; the first load does not say "Updated"', async () => {
  const { log, view } = setup();
  const v = view();
  const d = deferred();
  const p = v.run(d.promise);
  assert.equal(v.s.loading, true);
  await wait(25);
  d.resolve('new');
  await p;
  assert.deepEqual(log, ['loading', 'dismiss']);
  assert.deepEqual(v.s, { data: 'new', error: '', loading: false, failed: false });
});

test('a fast filter change skips the loading toast but confirms the update', async () => {
  const { log, view } = setup();
  const v = view();
  await v.run(Promise.resolve(1));
  await v.run(Promise.resolve(2));
  await wait(25);
  assert.deepEqual(log, ['updated']);
});

test('an older, slower answer never replaces the newer one', async () => {
  const { log, view } = setup();
  const v = view();
  const slow = deferred();
  const fast = deferred();
  const a = v.run(slow.promise);
  const b = v.run(fast.promise);
  fast.resolve('last 7 days');
  await b;
  slow.resolve('all time');
  await a;
  assert.equal(v.s.data, 'last 7 days');
  // ...nor does an older failure.
  const bad = deferred();
  const c = v.run(bad.promise);
  await v.run(Promise.resolve('this month'));
  bad.reject(new Error('timeout'));
  await c;
  assert.deepEqual(v.s, { data: 'this month', error: '', loading: false, failed: false });
  assert.ok(!log.some((l) => l.includes('timeout')));
});

test('still loading while the newer request is out, even if the older one lands', async () => {
  const { view } = setup();
  const v = view();
  const newer = deferred();
  const a = v.run(Promise.resolve('older'));
  const b = v.run(newer.promise);
  await a;
  assert.deepEqual(v.s, { data: 'old', error: '', loading: true, failed: false });
  newer.resolve('newer');
  await b;
  assert.equal(v.s.loading, false);
});

test('a failure marks the old figures as not to be shown, says why, and a retry recovers', async () => {
  const { log, view } = setup();
  const v = view();
  await v.run(Promise.reject(new Error('boom')));
  assert.deepEqual(v.s, { data: 'old', error: 'boom', loading: false, failed: true });
  assert.deepEqual(log, ['Could not load the data: boom']);
  await v.run(Promise.resolve('ok'));
  assert.deepEqual(v.s, { data: 'ok', error: '', loading: false, failed: false });
});

test('two views loading together share one toast until both finish', async () => {
  const { log, view } = setup();
  const [a, b] = [view(), view()];
  await a.run(Promise.resolve(1));
  const [x, y] = [deferred(), deferred()];
  const p = a.run(x.promise);
  const q = b.run(y.promise);
  await wait(25);
  x.resolve();
  await p;
  assert.deepEqual(log, ['loading']);
  y.resolve();
  await q;
  assert.deepEqual(log, ['loading', 'dismiss', 'updated']);
});

test('leaving the page mid-load removes the toast and drops the answer', async () => {
  const { log, view } = setup();
  const v = view();
  const d = deferred();
  const p = v.run(d.promise);
  await wait(25);
  v.cancel();
  assert.deepEqual(log, ['loading', 'dismiss']);
  d.resolve('late');
  await p;
  assert.equal(v.s.data, 'old');
});
