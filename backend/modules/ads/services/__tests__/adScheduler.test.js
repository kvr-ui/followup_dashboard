const test = require('node:test');
const assert = require('node:assert/strict');

const { firstRunDelay } = require('../scheduler');

const MIN = 60 * 1000;
const DAY = 1440 * MIN;
const now = Date.parse('2026-12-12T10:36:00Z');
const ago = (m) => new Date(now - m * MIN);

test('fresh install, no history: the plain 2-minute boot delay', () => {
  assert.equal(firstRunDelay({ now, intervalMs: DAY }), 2 * MIN);
});

test('a restart soon after a successful sync waits out the interval', () => {
  const d = firstRunDelay({ now, intervalMs: DAY, lastSuccessAt: ago(10), lastAttemptAt: ago(10) });
  assert.equal(d, DAY - 10 * MIN);
});

test('a recent failed or killed attempt holds off for the 30-minute cool-down', () => {
  const d = firstRunDelay({ now, intervalMs: DAY, lastSuccessAt: ago(3 * DAY / MIN), lastAttemptAt: ago(5) });
  assert.equal(d, 25 * MIN);
});

test('old history does not delay a sync that is due', () => {
  const d = firstRunDelay({ now, intervalMs: DAY, lastSuccessAt: ago(2 * DAY / MIN), lastAttemptAt: ago(2 * DAY / MIN) });
  assert.equal(d, 2 * MIN);
});
