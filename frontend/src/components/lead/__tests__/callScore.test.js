import test from 'node:test';
import assert from 'node:assert/strict';
import { averageScore, callScoreStats, isNoConversation } from '../callScore.js';

const sales = (score, callType = 'first_call') => ({ hasRecording: true, grade: { score, breakdown: { callType } } });
const noConv = () => sales(0, 'not_gradeable');

test('no-conversation calls are left out of the average (7418469841: 23 → 90)', () => {
  const calls = [noConv(), noConv(), noConv(), sales(90)];
  const s = callScoreStats(calls);
  assert.equal(s.average, 90);
  assert.equal(s.scored, 1);
  assert.equal(s.noConversation, 3);
  assert.equal(averageScore(calls), 90);
});

test('average of several sales calls, rounded; follow-ups and closings count', () => {
  const s = callScoreStats([sales(73, 'follow_up'), sales(83, 'follow_up'), sales(60, 'closing'), noConv()]);
  assert.equal(s.average, 72); // (73+83+60)/3 = 72
  assert.equal(s.scored, 3);
});

test('only no-conversation calls → no average (shown as —, not 0)', () => {
  const s = callScoreStats([noConv(), noConv()]);
  assert.equal(s.average, null);
  assert.equal(s.noConversation, 2);
});

test('every call lands in exactly one bucket', () => {
  const calls = [
    sales(80),
    noConv(),
    { hasRecording: true, grade: null, transcriptionStatus: 'pending' }, // awaiting score
    { hasRecording: false }, // missed / not recorded
    { hasRecording: true, grade: { score: 55 } }, // old grade with no breakdown: a sales call
  ];
  const s = callScoreStats(calls);
  assert.deepEqual(s, { total: 5, average: 68, scored: 2, noConversation: 1, pending: 1, unrecorded: 1 });
  assert.equal(s.scored + s.noConversation + s.pending + s.unrecorded, s.total);
});

test('empty and odd inputs do not crash', () => {
  assert.equal(callScoreStats([]).average, null);
  assert.equal(callScoreStats().total, 0);
  assert.equal(isNoConversation(null), false);
  assert.equal(isNoConversation({ grade: { score: 0 } }), false);
  // A score of 0 on a real sales call is still a sales call and counts.
  assert.equal(callScoreStats([sales(0), sales(100)]).average, 50);
});
