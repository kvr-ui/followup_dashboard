// Credit-waste guards in the grader. Sarvam is faked — these tests never spend credits.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.SARVAM_API_KEY = process.env.SARVAM_API_KEY || 'test-key';

// Keep the spend meter off the database: stub it before the grader requires it.
const usagePath = path.join(__dirname, '../services/apiUsage.js');
require.cache[usagePath] = { id: usagePath, filename: usagePath, loaded: true, exports: { record() {} } };

const grader = require('../services/grader');

const GRADE = {
  salesperson_speaker: 'speaker_0',
  call_type: 'follow_up',
  scores: { tone: { score: 10, why: 'polite' } },
  total: 55,
  summary: 'ok',
};

function fakeSarvam(responses) {
  const sent = [];
  global.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    const body = responses[Math.min(sent.length - 1, responses.length - 1)];
    return { ok: true, status: 200, json: async () => body };
  };
  return sent;
}

const reply = (content, extra = {}) => ({
  choices: [{ finish_reason: extra.finish || 'stop', message: { content, reasoning_content: extra.reasoning || null } }],
  usage: { prompt_tokens: 900, completion_tokens: extra.out || 300 },
});

const call = (chars, attempts = 0) => ({
  duration: 300,
  direction: 'outbound',
  outcome: null,
  gradeAttempts: attempts,
  transcript: { segments: [], text: Array.from({ length: Math.ceil(chars / 100) }, () => 'x'.repeat(99)).join('\n') },
});

test('a clean answer costs exactly one request', async () => {
  const sent = fakeSarvam([reply(JSON.stringify(GRADE))]);
  const r = await grader.gradeOne(call(2000));
  assert.equal(r.parsed.total, 55);
  assert.equal(sent.length, 1);
});

test('an empty answer (budget spent thinking) does NOT pay for a repair request', async () => {
  const sent = fakeSarvam([reply(null, { finish: 'length', out: 4096, reasoning: 'thinking about speakers...' })]);
  const r = await grader.gradeOne(call(2000));
  assert.equal(r.parsed, null);
  assert.equal(sent.length, 1, 'no second request for an empty answer');
  assert.match(r.error, /empty answer \(finish=length, out=4096/);
});

test('a finished JSON left in the reasoning is used for free', async () => {
  const reasoning = `Draft: {"total": "x"} ... final:\n${JSON.stringify(GRADE)}\nnow output it`;
  const sent = fakeSarvam([reply(null, { finish: 'length', out: 4096, reasoning })]);
  const r = await grader.gradeOne(call(2000));
  assert.equal(r.parsed.total, 55);
  assert.equal(sent.length, 1);
});

test('broken JSON in the answer still gets one repair request', async () => {
  const sent = fakeSarvam([reply('{"total": 55, "scores": {oops'), reply(JSON.stringify(GRADE))]);
  const r = await grader.gradeOne(call(2000));
  assert.equal(r.parsed.total, 55);
  assert.equal(sent.length, 2);
});

test('each retry sends a smaller transcript, never below the floor', () => {
  const long = call(40000);
  const sizes = [0, 1, 2, 3].map((a) => grader.transcriptText(long, grader.transcriptBudget({ ...long, gradeAttempts: a })).length);
  // +100 allows for the "[… N lines omitted …]" marker the trim inserts.
  assert.ok(sizes[0] <= 12100 && sizes[0] > 11000, `first try ~12k, got ${sizes[0]}`);
  assert.ok(sizes[1] <= 6100 && sizes[1] > 5000, `second try ~6k, got ${sizes[1]}`);
  assert.ok(sizes[2] <= 3100 && sizes[2] > 2500, `third try ~3k, got ${sizes[2]}`);
  assert.equal(sizes[3], sizes[2], 'floor holds');
});

test('thinking is switched off unless SARVAM_REASONING_EFFORT asks for it', async () => {
  const sent = fakeSarvam([reply(JSON.stringify(GRADE))]);
  await grader.gradeOne(call(2000));
  assert.equal(grader.REASONING_EFFORT, null);
  assert.ok('reasoning_effort' in sent[0], 'null must be sent explicitly — omitting it means "low"');
  assert.equal(sent[0].reasoning_effort, null);
});

test('a call too short to grade is labelled not_gradeable without a request', async () => {
  const Call = require('../models/Call');
  const writes = [];
  const orig = Call.updateOne;
  Call.updateOne = async (filter, update) => writes.push({ filter, update });
  try {
    const sent = fakeSarvam([reply(JSON.stringify(GRADE))]);
    const r = await grader.gradeCall({ _id: 'x', ...call(100) });
    assert.equal(sent.length, 0, 'no Sarvam request');
    assert.equal(r.ok, true);
    assert.equal(writes[0].filter['grade.score'], null, 'never overwrites an existing grade');
    assert.equal(writes[0].update.$set.grade.breakdown.callType, 'not_gradeable');
  } finally {
    Call.updateOne = orig;
  }
});

test('the retry request really carries the shorter transcript', async () => {
  const sent = fakeSarvam([reply(JSON.stringify(GRADE))]);
  await grader.gradeOne(call(40000, 1));
  assert.ok(sent[0].messages[1].content.length < 7000);
});
