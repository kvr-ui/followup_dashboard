import test from 'node:test';
import assert from 'node:assert/strict';
import { createSync, onSync } from '../sync.js';
import { createLatestRunner, createLoadTracker } from '../loadTracker.js';
import { createResponseCache } from '../responseCache.js';

function setup(polls, { post, state = 'started', name = 'Meta', giveUpMs = 5000 } = {}) {
  const log = [];
  const toast = {
    loading: (m) => (log.push(m), 7),
    success: (m) => log.push(m),
    info: (m) => log.push(m),
    error: (m) => log.push(m),
    dismiss: (id) => log.push(`dismiss ${id}`),
  };
  const api = async (path, o) => {
    if (o) {
      if (post) throw post;
      return { state };
    }
    const next = polls.length > 1 ? polls.shift() : polls[0];
    if (next instanceof Error) throw next;
    return next;
  };
  const sync = createSync({ name, path: '/x', api, toast, clearCache: () => log.push('clear'), pollMs: 1, giveUpMs });
  return { log, sync };
}
const running = { running: true };
const done = { running: false, error: null, skipped: [], lastSyncedAt: 'T' };

test('the toast stays up until the new figures are on screen', async () => {
  const { log, sync } = setup([running, running, done]);
  const off = onSync(async () => {
    await new Promise((r) => setTimeout(r, 5));
    log.push('reloaded');
  });
  assert.equal(await sync(), 'T');
  off();
  assert.deepEqual(log, ['Syncing with Meta…', 'clear', 'reloaded', 'Synced with Meta', 'dismiss 7']);
});

test('a failed sync says why and leaves the figures alone', async () => {
  const { log, sync } = setup([{ ...done, error: 'token expired' }]);
  assert.equal(await sync(), null);
  assert.deepEqual(log, ['Syncing with Meta…', 'Could not sync with Meta: token expired', 'dismiss 7']);
  const refused = setup([done], { post: new Error('limited') });
  assert.equal(await refused.sync(), null);
  assert.match(refused.log[1], /limited/);
});

test('parts that could not be refreshed are named', async () => {
  const { log, sync } = setup([{ ...done, skipped: ['new leads'] }]);
  await sync();
  assert.ok(log.includes('Synced with Meta, except new leads'));
});

test('pressed again within a minute: says so, and still reloads the page', async () => {
  const { log, sync } = setup([done], { state: 'fresh', name: 'Bigin' });
  assert.equal(await sync(), 'T');
  assert.deepEqual(log, [
    'Syncing with Bigin…',
    'clear',
    'Already up to date with Bigin: synced less than a minute ago',
    'dismiss 7',
  ]);
});

test('a dropped poll or two is ridden out; a dead server or an endless run is not', async () => {
  const blip = new Error('network');
  assert.equal(await setup([running, blip, blip, done]).sync(), 'T');
  assert.equal(await setup([blip]).sync(), null);
  assert.equal(await setup([running], { giveUpMs: 30 }).sync(), null);
});

test('a full sync starts at its own address, reports at the shared one, and has its own words', async () => {
  const asked = [];
  const said = [];
  const say = (m) => (said.push(m), 1);
  const sync = createSync({
    name: 'Bigin',
    path: '/x',
    startPath: '/x/full',
    busyText: 'Full…',
    doneText: 'Full done',
    api: async (path, o) => (asked.push(`${o ? o.method : 'GET'} ${path}`), o ? { state: 'started' } : done),
    toast: { loading: say, success: say, info: say, error: say, dismiss() {} },
    clearCache() {},
  });
  await sync();
  assert.deepEqual(asked, ['POST /x/full', 'GET /x']);
  assert.deepEqual(said, ['Full…', 'Full done']);
});

test('logging out mid-sync stops the polling and leaves no toast behind', async () => {
  const { log, sync } = setup([running]);
  let gone = false;
  setTimeout(() => (gone = true), 10);
  assert.equal(await sync(() => gone), null);
  assert.deepEqual(log, ['Syncing with Meta…', 'dismiss 7']);
});

test('reload() asks again with the figures left up, and shows a load when there are none to keep', async () => {
  const states = [];
  const tracker = createLoadTracker({ loading: () => 1, dismiss() {}, success() {}, error() {} });
  const cache = createResponseCache();
  const s = { data: null, error: null };
  const runner = createLatestRunner(
    tracker,
    { setLoading: (v) => states.push(v), setFailed: (v) => (s.failed = v) },
    cache
  );
  await runner.reload(); // nothing asked for yet
  let answer = async () => 'old';
  const run = () => runner.run(() => cache.get('/x', () => answer()), (d) => (s.data = d), (e) => (s.error = e));
  await run();
  assert.deepEqual(states, [true, false]);

  answer = async () => 'new';
  await runner.reload();
  assert.equal(s.data, 'new');
  assert.deepEqual(states, [true, false], 'never covered');

  answer = async () => Promise.reject(new Error('down'));
  await runner.reload();
  assert.equal(s.data, 'new');
  assert.match(s.error, /Could not refresh: down/);

  await run(); // a visible failure hides the figures; the next reload must recover them
  assert.equal(s.failed, true);
  answer = async () => 'back';
  await runner.reload();
  assert.deepEqual([s.data, s.failed, s.error], ['back', false, '']);

  // Overtaking a visible load must not leave it loading for ever.
  let slow;
  answer = () => new Promise((r) => (slow = r));
  const p = run();
  answer = async () => 'latest';
  await runner.reload();
  slow('stale');
  await p;
  assert.equal(s.data, 'latest');
  assert.equal(states.at(-1), false);
});
