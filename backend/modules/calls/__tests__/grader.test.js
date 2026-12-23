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
  // Criteria that really add up to the total: the grade is computed from them.
  scores: {
    context_recall: { score: 15, why: 'recalled' },
    objection_progress: { score: 15, why: 'partly' },
    new_value: { score: 10, why: 'repeated' },
    urgency: { score: 5, why: 'mild' },
    next_step: { score: 0, why: 'none' },
    tone: { score: 10, why: 'polite' },
  },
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

// ── The grade is the rubric sum, never the model's own total ──────────────
const FIRST = (over = {}) => ({
  call_type: 'first_call',
  scores: {
    opening: { score: 10, why: 'a' },
    needs_discovery: { score: 25, why: 'b' },
    product_pitch: { score: 20, why: 'c' },
    objection_handling: { score: 20, why: 'd' },
    next_step: { score: 5, why: 'e' },
    tone: { score: 10, why: 'f' },
  },
  total: 100,
  summary: 's',
  ...over,
});

test('rubric: the model total is ignored — criteria 10+25+20+20+5+10 grade 90, not 100', () => {
  const g = grader.toGrade(FIRST());
  assert.strictEqual(g.score, 90);
  assert.strictEqual(g.breakdown.scores.next_step.why, 'e', 'the reasons survive');
});

test('rubric: a total LOWER than the criteria is corrected upward too', () => {
  assert.strictEqual(grader.toGrade(FIRST({ total: 40 })).score, 90);
});

test('rubric: a criterion over its maximum is capped; negatives and junk count 0', () => {
  const g = grader.applyRubric(
    FIRST({
      scores: {
        opening: { score: 15 },
        needs_discovery: { score: -5 },
        product_pitch: { score: 'abc' },
        objection_handling: { score: null },
        next_step: { score: 7.6 },
        tone: {},
      },
    })
  );
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(g.scores).map(([k, v]) => [k, v.score])),
    { opening: 10, needs_discovery: 0, product_pitch: 0, objection_handling: 0, next_step: 8, tone: 0 }
  );
  assert.strictEqual(g.total, 18);
});

test('rubric: bare-number criteria (older answers) are read', () => {
  const g = grader.applyRubric({ call_type: 'first_call', scores: { opening: 10, tone: 5 }, total: 99 });
  assert.strictEqual(g.total, 15);
  assert.deepStrictEqual(g.scores.opening, { score: 10, why: '' });
});

test("rubric: the other rubric's criteria and junk keys are dropped", () => {
  // A follow-up call with a stray first-call "opening" and a junk "why" key.
  const g = grader.applyRubric({
    call_type: 'follow_up',
    scores: {
      opening: { score: 10 },
      why: 'junk',
      context_recall: { score: 15 },
      objection_progress: { score: 30 },
      new_value: { score: 20 },
      urgency: { score: 15 },
      next_step: { score: 10 },
      tone: { score: 10 },
    },
    total: 100,
  });
  assert.strictEqual(g.total, 100);
  assert.ok(!('opening' in g.scores) && !('why' in g.scores));
  // The same call with objection_handling: 30 in place of a follow-up criterion was a
  // real prod grade summing to 115; it is now capped at the follow-up rubric.
  assert.ok(g.total <= 100);
});

test('rubric: a missing criterion counts 0 and is shown as 0', () => {
  const g = grader.applyRubric({ call_type: 'first_call', scores: { opening: { score: 10, why: 'x' } }, total: 80 });
  assert.strictEqual(g.total, 10);
  assert.strictEqual(Object.keys(g.scores).length, 6);
  assert.deepStrictEqual(g.scores.tone, { score: 0, why: '' });
});

test('rubric: closing uses the follow-up rubric; max is 100 for every type', () => {
  for (const type of ['first_call', 'follow_up', 'closing']) {
    const sum = Object.values(grader.RUBRICS[type]).reduce((a, b) => a + b, 0);
    assert.strictEqual(sum, 100, type);
  }
  const g = grader.applyRubric({ call_type: 'closing', scores: { urgency: { score: 15 }, opening: { score: 10 } }, total: 70 });
  assert.strictEqual(g.total, 15);
});

test('rubric: labelled one type but scored on the other rubric → the criteria win', () => {
  const g = grader.applyRubric({ ...FIRST(), call_type: 'follow_up' });
  assert.strictEqual(g.total, 90);
  assert.strictEqual(g.call_type, 'follow_up', 'the label itself is kept');
});

test('rubric: unknown call type → the rubric the criteria match', () => {
  assert.strictEqual(grader.applyRubric({ ...FIRST(), call_type: 'weird' }).total, 90);
  assert.strictEqual(grader.applyRubric({ ...FIRST(), call_type: undefined }).total, 90);
});

test('rubric: not_gradeable is always 0, whatever the criteria say', () => {
  const g = grader.toGrade({ call_type: 'not_gradeable', scores: { tone: { score: 5 } }, total: 5 });
  assert.strictEqual(g.score, 0);
});

test('rubric: idempotent, and tolerant of missing scores', () => {
  const once = grader.applyRubric(FIRST());
  assert.deepStrictEqual(grader.applyRubric(once), once);
  assert.strictEqual(grader.applyRubric(null), null);
  assert.deepStrictEqual(grader.applyRubric({ total: 5 }), { total: 5 });
});
