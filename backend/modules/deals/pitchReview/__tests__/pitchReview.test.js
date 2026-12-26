// Pitch review: the rules that turn a model's observations into the stored
// flag, the "Do NOT say" guard, the evidence merge, and the promise that a
// review only ever READS Bigin. Sarvam and Bigin are faked — no credits spent.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.SARVAM_API_KEY = process.env.SARVAM_API_KEY || 'test-key';

// Keep the spend meter off the database.
const usagePath = path.join(__dirname, '../../../calls/services/apiUsage.js');
require.cache[usagePath] = { id: usagePath, filename: usagePath, loaded: true, exports: { record() {} } };

// A Bigin client that can only read: any write is a test failure.
const zohoPath = path.join(__dirname, '../../../../services/zoho.js');
const biginGets = [];
let biginPages = [];
const forbidden = (name) => () => {
  throw new Error(`pitch review attempted a Bigin write: ${name}`);
};
require.cache[zohoPath] = {
  id: zohoPath,
  filename: zohoPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    apiGet: async (p) => {
      biginGets.push(p);
      const page = biginPages.shift() || { data: [], info: { more_records: false } };
      return { ok: true, json: page };
    },
    writeRecord: forbidden('writeRecord'),
    updateRecord: forbidden('updateRecord'),
    deleteRecord: forbidden('deleteRecord'),
    addNote: forbidden('addNote'),
    updateTaskStatus: forbidden('updateTaskStatus'),
  },
};

const fs = require('node:fs');
const os = require('node:os');
const P = require('../playbook');
const reviewer = require('../reviewer');
const evidence = require('../evidence');

const stagesWith = (overrides = {}) =>
  P.STAGES.map((s) => ({ key: s.key, label: s.label, status: overrides[s.key] || 'done', evidence: null }));

// ─── history ────────────────────────────────────────────────────────────────

test('history: a replaced review is kept, a first review adds nothing', () => {
  const { historyPush, present } = require('../service');
  assert.deepEqual(historyPush({ status: 'pending', reviewedAt: null }), {});
  const at = new Date('2026-12-22T13:07:41Z');
  const push = historyPush({ reviewedAt: at, leadTemperature: 'hot', nextCall: { objective: 'x' }, inputsHash: 'h' }).$push.history;
  assert.equal(push.$slice, -20);
  assert.equal(push.$each[0].leadTemperature, 'hot');
  assert.deepEqual(push.$each[0].nextCall, { objective: 'x' });
  assert.equal('inputsHash' in push.$each[0], false);
  const shown = present({ leadTemperature: 'warm', history: [{ leadTemperature: 'cold' }, push.$each[0]] });
  assert.deepEqual(shown.history.map((h) => h.leadTemperature), ['hot', 'cold']);
  assert.deepEqual(present({}).history, []);
});

test('temperature: Hot is never moved down; the new suggestions still come through', () => {
  const { keepHot } = require('../service');
  const next = (t) => ({ leadTemperature: t, temperatureReason: 'new', summary: 'new', nextCall: { objective: 'new' } });
  const hot = { leadTemperature: 'hot', temperatureReason: 'ready to pay' };
  for (const t of ['ready_to_close', 'warm', 'cold', null]) {
    const r = keepHot(hot, next(t));
    assert.equal(r.leadTemperature, 'hot');
    assert.equal(r.temperatureReason, 'ready to pay');
    assert.equal(r.summary, 'new');
    assert.deepEqual(r.nextCall, { objective: 'new' });
  }
  assert.equal(keepHot(hot, next('hot')).temperatureReason, 'new');
  assert.equal(keepHot({ leadTemperature: 'warm' }, next('cold')).leadTemperature, 'cold');
  assert.equal(keepHot({ leadTemperature: 'ready_to_close' }, next('warm')).leadTemperature, 'warm', 'only Hot is kept');
  assert.equal(keepHot({ leadTemperature: 'ready_to_close' }, next('hot')).leadTemperature, 'hot');
  assert.equal(keepHot({ leadTemperature: 'cold' }, next('hot')).leadTemperature, 'hot');
  assert.equal(keepHot({ leadTemperature: null }, next('warm')).leadTemperature, 'warm');
});

test('temperature trail: one step per change, oldest first, unset ones skipped', () => {
  const { present } = require('../service');
  const r = (leadTemperature, reviewedAt, temperatureReason = null) => ({ leadTemperature, reviewedAt, temperatureReason });
  const trail = (cur, history, o) => present({ ...cur, history }, o).temperatureTrail;
  assert.deepEqual(trail(r('warm', 'd4', 'w2'), [r(null, 'd0'), r('hot', 'd1', 'h'), r('warm', 'd3', 'w1')], { closed: true }), [
    { temperature: 'hot', reason: 'h', since: 'd1' },
    { temperature: 'warm', reason: 'w2', since: 'd3' },
  ]);
  assert.equal(trail(r('warm', 'd3'), [r('warm', 'd1'), r('hot', 'd2')]).length, 3);
  assert.deepEqual(trail(r(null, 'd1'), []), []);
  assert.deepEqual(present({}).temperatureTrail, []);
});

test('temperature: a closed deal has none now, but keeps what it was in its history', () => {
  const { present } = require('../service');
  const review = { leadTemperature: 'hot', temperatureReason: 'x', summary: 's', nextCall: { objective: 'o' }, history: [{ leadTemperature: 'warm', temperatureReason: 'y', summary: 'h' }] };
  const shown = present(review, { closed: true });
  assert.equal(shown.leadTemperature, null);
  assert.equal(shown.temperatureReason, null);
  assert.equal(shown.history[0].leadTemperature, 'warm');
  assert.deepEqual(shown.temperatureTrail.map((s) => s.temperature), ['warm', 'hot']);
  assert.equal(shown.summary, 's');
  assert.equal(shown.nextCall.objective, 'o');
  assert.equal(present(review).leadTemperature, 'hot');
});

// ─── playbook ───────────────────────────────────────────────────────────────

test('every product has a loaded, fingerprinted script', () => {
  for (const p of P.PRODUCTS.products) {
    assert.match(p.text, /Winning Call Script/, p.key);
    assert.match(p.version, /^[0-9a-f]{12}$/, p.key);
  }
});

test('course track: Inter vs CA Foundation vs school Foundation vs unknown', () => {
  assert.equal(P.courseTrack('F2F - Intermediate'), 'ca_inter');
  assert.equal(P.courseTrack('Intermediate - Regular'), 'ca_inter');
  assert.equal(P.courseTrack('F2F - Foundation'), 'ca_foundation', 'F2F Foundation is CA Foundation, not school');
  assert.equal(P.courseTrack('FS - 11'), 'foundation_school');
  assert.equal(P.courseTrack(null), 'unknown');
  assert.equal(P.courseTrack('Kit only'), 'other');
});

test('product: chosen from the Course Category, default when unset', () => {
  assert.equal(P.productFor('F2F - Intermediate').key, 'f2f');
  assert.equal(P.productFor('f2f - foundation ').key, 'f2f', 'case and spaces ignored');
  assert.equal(P.productFor('FS - 12').key, 'foundation_school');
  assert.equal(P.productFor('Intermediate - Regular - G1').key, 'online_live');
  assert.equal(P.productFor('Intermediate - Kit').key, 'online_live');
  assert.equal(P.productFor(null).key, 'online_live');
});

test('product: each has its own version, so one script edit re-reviews one product', () => {
  const versions = P.PRODUCTS.products.map((p) => p.version);
  assert.equal(new Set(versions).size, versions.length);
});

test('stage weights add up to 100 for every product', () => {
  assert.equal(P.STAGES.reduce((n, s) => n + s.weight, 0), 100);
  for (const p of P.PRODUCTS.products) assert.equal(p.stages.reduce((n, s) => n + s.weight, 0), 100, p.key);
});

// A throwaway playbook directory, to test the loader's rules without touching the real one.
function playbook(config, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playbook-'));
  fs.writeFileSync(path.join(dir, 'products.json'), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const SCRIPT_A = '# Winning Call Script A';

test('loader: a DRAFT script falls back to the default script until it is replaced', () => {
  const config = {
    default: 'live',
    products: [
      { key: 'f2f', match: ['F2F - *'], script: 'f2f.md', guidance: 'face to face' },
      { key: 'live', match: ['*'], script: 'live.md' },
    ],
  };
  const draft = P.loadProducts(playbook(config, { 'f2f.md': '<!-- STATUS: DRAFT -->\n# todo', 'live.md': SCRIPT_A }));
  const f2f = draft.byKey.get('f2f');
  assert.equal(f2f.draft, true);
  assert.equal(f2f.text, SCRIPT_A);
  assert.equal(f2f.scriptUsed, 'live.md');

  const ready = P.loadProducts(playbook(config, { 'f2f.md': '# Winning Call Script F2F', 'live.md': SCRIPT_A }));
  assert.equal(ready.byKey.get('f2f').draft, false);
  assert.match(ready.byKey.get('f2f').text, /F2F/);
  assert.notEqual(ready.byKey.get('f2f').version, f2f.version, 'replacing the draft re-reviews F2F deals');
  assert.equal(ready.byKey.get('live').version, draft.byKey.get('live').version, 'and leaves the others alone');
});

test('loader: stage overrides apply, and bad configs fail loudly', () => {
  const base = { default: 'live', products: [{ key: 'live', match: ['*'], script: 'live.md' }] };
  const withStages = (stages, skip) => ({ default: 'live', products: [{ key: 'live', match: ['*'], script: 'live.md', stages, skip }] });
  const ok = P.loadProducts(playbook(withStages({ daily_flow: { weight: 5 }, proof: { weight: 15, core: true } }), { 'live.md': SCRIPT_A }));
  const st = Object.fromEntries(ok.byKey.get('live').stages.map((s) => [s.key, s]));
  assert.equal(st.daily_flow.weight, 5);
  assert.equal(st.proof.core, true);

  const fails = (config, re) => assert.throws(() => P.loadProducts(playbook(config, { 'live.md': SCRIPT_A })), re);
  fails(withStages({ daily_flow: { weight: 5 } }), /add up to 100/);
  fails(withStages({ pricing: { weight: 10 } }), /unknown stage "pricing"/);
  fails(withStages({}, ['nonsense']), /skips unknown stage/);
  fails({ ...base, default: 'nope' }, /default product "nope"/);
  assert.throws(() => P.loadProducts(playbook(base, { 'live.md': '<!-- STATUS: DRAFT -->' })), /DRAFT/);
});

// ─── score + flag ───────────────────────────────────────────────────────────

test('score: not_applicable leaves the denominator, partial is half', () => {
  assert.equal(reviewer.scoreStages(stagesWith()), 100);
  assert.equal(reviewer.scoreStages(stagesWith({ diagnosis: 'not_applicable' })), 100);
  // discovery partial: 10 of 20 lost -> 90
  assert.equal(reviewer.scoreStages(stagesWith({ discovery: 'partial' })), 90);
  const none = P.STAGES.map((s) => ({ key: s.key, status: 'not_applicable' }));
  assert.equal(reviewer.scoreStages(none), null);
});

test('flag: complete needs every core stage, the score, and no blocking risk', () => {
  const stages = stagesWith();
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: true, stages, score: 100, riskFlags: [] }), 'complete');
  assert.equal(
    reviewer.deriveCompletion({ pitchEvidence: true, stages, score: 100, riskFlags: ['no_fixed_callback'] }),
    'partial',
    'a blocking risk caps it at partial'
  );
  assert.equal(
    reviewer.deriveCompletion({ pitchEvidence: true, stages, score: 100, riskFlags: ['self_serve_redirect'] }),
    'complete',
    'a non-blocking risk does not'
  );
});

test('flag: two missed core stages is incomplete; a low score too', () => {
  const two = stagesWith({ fees: 'missed', close: 'missed' });
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: true, stages: two, score: 70, riskFlags: [] }), 'incomplete');
  const one = stagesWith({ fees: 'missed' });
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: true, stages: one, score: 40, riskFlags: [] }), 'incomplete');
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: true, stages: one, score: 80, riskFlags: [] }), 'partial');
});

test('flag: marked Pitched with no pitch in the evidence is unverified', () => {
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: false, stages: stagesWith(), score: 100, riskFlags: [] }), 'unverified');
  const nothing = P.STAGES.map((s) => ({ key: s.key, status: 'missed' }));
  assert.equal(reviewer.deriveCompletion({ pitchEvidence: true, stages: nothing, score: 0, riskFlags: [] }), 'unverified');
});

// ─── normalise + compliance guard ──────────────────────────────────────────

const MODEL_OUT = {
  pitch_evidence: true,
  lead_profile: { attempt_or_class: '12th', decision_maker: 'mother', prior_marks: 'unknown' },
  stages: {
    discovery: { status: 'done', evidence: 'asked class and stream' },
    diagnosis: { status: 'missed', evidence: 'no keyword talk' },
    differentiator: { status: 'partial' },
    daily_flow: 'missed',
    proof: { status: 'bogus' },
    fees: { status: 'done' },
    objection_handling: { status: 'partial' },
    close: { status: 'missed' },
  },
  objections: [{ objection: 'wants offline', status: 'unresolved', script_reply: 'Home tuition மாதிரி தான்' }],
  risk_flags: ['no_fixed_callback', 'made_up_flag', 'no_fixed_callback'],
  lead_temperature: 'warm',
  summary: 'Parent interested, wants offline.',
  next_call: {
    objective: 'Get the mother on the line and send the payment link',
    opener: 'Fees ₹45,000 தான் — remember?',
    talking_points: [
      { say: 'We have 90% pass rate', why: 'proof' },
      { say: '10 students-க்கு ஒரு tutor', why: 'answers offline fear' },
    ],
    objection_prep: [{ if_lead_says: 'offline?', reply: 'Our one-to-one tutor will guide' }],
    close_ask: 'Payment link அனுப்புறேன்',
    avoid: ['pass rates'],
  },
};

const SCHOOL = P.productFor('FS - 12');
const LIVE = P.productFor('Intermediate - Regular');

test('normalise: enums enforced, unknown flags dropped, a skipped stage forced n/a', () => {
  const r = reviewer.normalise(MODEL_OUT, { product: SCHOOL });
  const st = Object.fromEntries(r.stages.map((s) => [s.key, s.status]));
  assert.equal(st.diagnosis, 'not_applicable');
  assert.equal(st.proof, 'missed', 'an invalid status becomes missed, never stored raw');
  assert.equal(st.daily_flow, 'missed', 'a bare string status is accepted');
  assert.deepEqual(r.riskFlags, ['no_fixed_callback']);
  assert.equal(r.leadProfile.priorMarks, null, '"unknown" is not a fact');
  assert.equal(r.leadProfile.decisionMaker, 'mother');
  assert.equal(r.stages.length, P.STAGES.length);
});

test('normalise: the score and flag are computed, not taken from the model', () => {
  const r = reviewer.normalise({ ...MODEL_OUT, total: 99, pitch_completion: 'complete' }, { product: LIVE });
  assert.equal(r.scriptAdherence, reviewer.scoreStages(r.stages, LIVE));
  assert.notEqual(r.pitchCompletion, 'complete');
});

test('guard: fee figures are rewritten, forbidden claims removed', () => {
  const r = reviewer.normalise(MODEL_OUT, { product: LIVE });
  assert.doesNotMatch(r.nextCall.opener, /45,000/);
  assert.match(r.nextCall.opener, /today's confirmed fee/);
  assert.equal(r.nextCall.talkingPoints.length, 1, 'the pass-rate point is gone');
  assert.match(r.nextCall.talkingPoints[0].say, /10 students/);
  assert.equal(r.nextCall.objectionPrep.length, 0, 'the one-to-one reply is gone');
  assert.ok(r.complianceNotes.some((n) => /pass-rate/.test(n)));
  assert.ok(r.complianceNotes.some((n) => /one-to-one/.test(n)));
  assert.ok(r.complianceNotes.some((n) => /fee figure/.test(n)));
});

test('guard: the office rule follows the product (F2F is in Mylapore, Chennai)', () => {
  const F2F = P.productFor('F2F - Intermediate');
  const line = 'Visit our Mylapore centre on Saturday at 11 am';
  let notes = [];
  assert.equal(reviewer.guard(line, notes, 'x', F2F), line);
  assert.equal(notes.length, 0);
  notes = [];
  assert.equal(reviewer.guard(line, notes, 'x', LIVE), null, 'an online lead is never sent to a centre');
  assert.match(notes[0], /office outside Coimbatore/);
  notes = [];
  assert.equal(reviewer.guard('Come to our Madurai branch', notes, 'x', F2F), null);
  assert.match(reviewer.systemPrompt('ca_inter', F2F), /anywhere but Coimbatore \/ Chennai \/ Mylapore/);
});

test('F2F has its own finished script, built from won F2F deals', () => {
  const F2F = P.productFor('F2F - Foundation');
  assert.equal(F2F.draft, false);
  assert.equal(F2F.scriptUsed, 'f2f.md');
  assert.match(F2F.text, /Winning Call Script \(F2F/);
  assert.notEqual(F2F.text, LIVE.text);
});

test('guard: ordinary numbers (times, marks, slots) survive', () => {
  const notes = [];
  assert.equal(reviewer.guard('Call at 7 pm; slots 6–9, 7–10; scored 134', notes, 'x'), 'Call at 7 pm; slots 6–9, 7–10; scored 134');
  assert.equal(notes.length, 0);
});

// ─── parsing ────────────────────────────────────────────────────────────────

test('parseJson: fenced, wrapped in prose, and truncated at the cap', () => {
  assert.deepEqual(reviewer.parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(reviewer.parseJson('Here you go: {"a":1} thanks'), { a: 1 });
  const cut = '{"stages":{"discovery":{"status":"done"}},"next_call":{"objective":"pay","talking_points":[{"say":"x"},{"say":"y';
  const p = reviewer.parseJson(cut);
  assert.equal(p.next_call.objective, 'pay');
  assert.equal(reviewer.parseJson('no json here'), null);
});

// ─── prompt ─────────────────────────────────────────────────────────────────

test("prompt carries the product's whole script, its guidance and the level rules", () => {
  const inter = reviewer.systemPrompt('ca_inter', LIVE);
  assert.ok(inter.includes(LIVE.text));
  assert.match(inter, /CA INTERMEDIATE/);
  assert.match(inter, /PRODUCT: Online Live/);
  const school = reviewer.systemPrompt('foundation_school', SCHOOL);
  assert.match(school, /SCHOOL FOUNDATION/);
  assert.match(school, /Always mark diagnosis not_applicable/);
  const f2f = reviewer.systemPrompt('ca_foundation', P.productFor('F2F - Foundation'));
  assert.match(f2f, /PRODUCT: F2F/);
  assert.match(f2f, /CA FOUNDATION/);
  assert.doesNotMatch(f2f, /SCHOOL FOUNDATION/, 'F2F Foundation is not a school lead');
});

test('prompt: the temperature is judged from the lead alone, never from rep mistakes', () => {
  for (const course of ['Intermediate - Regular', 'FS - 11', 'F2F - Foundation', null]) {
    const s = reviewer.systemPrompt(P.courseTrack(course), P.productFor(course));
    assert.match(s, /judge ONLY THE LEAD/);
    assert.match(s, /rep's performance NEVER changes the temperature/);
    assert.match(s, /hot even if the rep never sent the link/);
    assert.ok(s.includes(`"lead_temperature": "${P.LEAD_TEMPERATURE.join('|')}"`), 'the output offers every stored value');
    assert.match(s, /"rep_tips"/);
  }
});

test('normalise: every temperature is accepted however it is spelled; anything else is unset', () => {
  const t = (lead_temperature) => reviewer.normalise({ ...MODEL_OUT, lead_temperature }, { product: LIVE }).leadTemperature;
  for (const v of ['ready_to_close', 'Ready to Close', 'ready-to-close', ' READY_TO_CLOSE ']) assert.equal(t(v), 'ready_to_close');
  assert.equal(t('HOT'), 'hot');
  for (const v of ['boiling', 'ready', '', null, undefined, 3, ['hot'], {}]) assert.equal(t(v), null);
});

test('temperature: checked against the facts the model gave', () => {
  const t = (lead_temperature, f) => reviewer.deriveTemperature({ lead_temperature, lead_readiness: f && { agreed_to_pay: false, wants_to_join: false, comparing: false, waiting_months: false, ...f } });
  const wants = { wants_to_join: true };
  // Hot only on an agreement to pay: it can never be taken back.
  assert.equal(t('hot', { ...wants, agreed_to_pay: true }), 'hot');
  assert.equal(t('hot', wants), 'ready_to_close');
  assert.equal(t('hot', {}), 'warm');
  assert.equal(t('hot', { ...wants, agreed_to_pay: 'true' }), 'ready_to_close', 'a string is not an agreement');
  // Ready to Close is a wish to join, not shopping around or putting it off.
  assert.equal(t('ready_to_close', wants), 'ready_to_close');
  assert.equal(t('warm', wants), 'ready_to_close');
  assert.equal(t('ready_to_close', {}), 'warm');
  assert.equal(t('ready_to_close', { ...wants, comparing: true }), 'warm');
  assert.equal(t('ready_to_close', { ...wants, waiting_months: true }), 'warm');
  assert.equal(t('warm', { ...wants, comparing: true }), 'warm');
  // Nothing lifts a cold lead.
  assert.equal(t('cold', wants), 'cold');
  // Left out by the model: the facts decide.
  assert.equal(t(undefined, { ...wants, agreed_to_pay: true }), 'hot');
  assert.equal(t(null, wants), 'ready_to_close');
  assert.equal(t('boiling', { waiting_months: true }), 'cold');
  assert.equal(t('', {}), 'warm');
  // No usable facts: the choice stands, and nothing is invented.
  for (const f of [undefined, null, [], 'x', {}]) {
    assert.equal(reviewer.deriveTemperature({ lead_temperature: 'hot', lead_readiness: f }), 'hot');
    assert.equal(reviewer.deriveTemperature({ lead_readiness: f }), null);
  }
});

test('lead text: clauses blaming the rep are dropped, the lead part stays', () => {
  const f = reviewer.leadOnly;
  assert.equal(f('Father will pay tomorrow, but the rep did not send the payment link.'), 'Father will pay tomorrow.');
  assert.equal(f('Father is ready to pay. The rep skipped the fees.'), 'Father is ready to pay.');
  assert.equal(f('Lead agreed to the January batch, but needs her husband\'s OK.'), "Lead agreed to the January batch, but needs her husband's OK.");
  assert.equal(f('The rep skipped everything.'), 'The rep skipped everything.', 'never left empty');
  assert.equal(f('Wants a progress report every month.'), 'Wants a progress report every month.');
  assert.equal(f(null), null);
  assert.equal(f(''), '');
});

test('rep tips: "send the payment link" only for a lead who agreed to pay', () => {
  const tips = (agreed_to_pay) => reviewer.normalise({ ...MODEL_OUT, lead_readiness: { agreed_to_pay, wants_to_join: true }, next_call: { ...MODEL_OUT.next_call, rep_tips: ['Send the payment link during the call', 'Fix a callback'] } }, { product: LIVE }).nextCall.repTips;
  assert.deepEqual(tips(true), ['Send the payment link during the call', 'Fix a callback']);
  assert.deepEqual(tips(false), ['Fix a callback']);
});

test('rep tips: at most three, guarded like every line; bad shapes dropped', () => {
  const tips = (rep_tips) => reviewer.normalise({ ...MODEL_OUT, next_call: { ...MODEL_OUT.next_call, rep_tips } }, { product: LIVE }).nextCall.repTips;
  assert.deepEqual(tips(['a tip', 'b tip', 'c tip', 'd tip']), ['a tip', 'b tip', 'c tip']);
  assert.deepEqual(tips(['Mention the 95% pass rate', null, { x: 1 }]), []);
  assert.deepEqual(tips(['Say the fee is ₹45,000 early']), ["Say the fee is today's confirmed fee early"]);
  for (const v of [undefined, null, 'text', {}]) assert.deepEqual(tips(v), []);
});

test('present: risk flags never leave the server; older reviews get advice for theirs', () => {
  const { present } = require('../service');
  for (const [code, f] of Object.entries(P.RISK_FLAGS)) assert.ok(f.tip, `${code} has a tip`);
  const old = { riskFlags: ['payment_link_not_sent', 'gone_flag'], nextCall: { objective: 'x' } };
  const shown = present({ ...old, history: [old, { riskFlags: null, nextCall: null }] });
  assert.doesNotMatch(JSON.stringify(shown), /riskFlags|payment_link_not_sent|gone_flag|blocking/);
  assert.deepEqual(shown.nextCall.repTips, [P.RISK_FLAGS.payment_link_not_sent.tip]);
  assert.deepEqual(shown.history[1].nextCall.repTips, [P.RISK_FLAGS.payment_link_not_sent.tip]);
  assert.equal(shown.history[0].nextCall, null);
  assert.deepEqual(present({ ...old, nextCall: { repTips: ['own tip'] } }).nextCall.repTips, ['own tip']);
});

test('score: per-product weights are used', () => {
  const custom = { ...LIVE, stages: LIVE.stages.map((s) => ({ ...s, weight: s.key === 'discovery' ? 50 : s.key === 'close' ? 20 : 5 })) };
  const stages = stagesWith({ discovery: 'missed' });
  assert.equal(reviewer.scoreStages(stages, custom), 50);
  assert.equal(reviewer.scoreStages(stages, LIVE), 80);
});

// ─── evidence ───────────────────────────────────────────────────────────────

test('Bigin durations parse; dial-outcome notes carry no evidence', () => {
  assert.equal(evidence.durationSec('09:51'), 591);
  assert.equal(evidence.durationSec('01:00:05'), 3605);
  assert.equal(evidence.durationSec(null), 0);
  assert.equal(evidence.usefulNote('NR'), false);
  assert.equal(evidence.usefulNote('Rang then Call Declined'), false);
  assert.equal(evidence.usefulNote('mom spoke, call back 1 pm'), true);
});

const seg = (speaker, text) => ({ speaker, text });
const CALLS = [
  {
    _id: 'c1',
    biginCallId: 'b1',
    startedAt: new Date('2026-12-16T10:00:00Z'),
    direction: 'outbound',
    duration: 300,
    transcriptionStatus: 'done',
    transcript: { segments: [seg('speaker_1', 'Focas la irunthu pesuren'), seg('speaker_0', 'sollunga')] },
    grade: { summary: 'intro call', breakdown: { salespersonSpeaker: 'speaker_1' } },
  },
  { _id: 'c2', startedAt: new Date('2026-12-17T10:00:00Z'), direction: 'inbound', duration: 40, transcriptionStatus: 'pending' },
];
const NOTES = [
  { biginCallId: 'b1', startedAt: new Date('2026-12-16T10:00:00Z'), note: 'mother spoke, wants offline', rep: 'veera' },
  { biginCallId: 'b9', startedAt: new Date('2026-12-15T09:00:00Z'), note: 'NR', rep: 'veera' },
];

test('merge: a mirrored call gets its Bigin note; an unrecorded Bigin call still counts', () => {
  const log = evidence.mergeLog(CALLS, NOTES);
  assert.equal(log.length, 3);
  assert.equal(log[0].id, 'bigin:b9', 'chronological');
  const c1 = log.find((e) => e.id === 'c1');
  assert.equal(c1.note, 'mother spoke, wants offline');
  assert.deepEqual(c1.transcriptLines, ['REP: Focas la irunthu pesuren', 'LEAD: sollunga']);
  assert.equal(log.find((e) => e.id === 'c2').transcriptLines, null);
});

test('render: bare dials are dropped, notes and transcripts are kept', () => {
  const log = evidence.mergeLog(CALLS, NOTES);
  const text = evidence.renderLog(log, evidence.allocate(log));
  assert.doesNotMatch(text, /Rep's Bigin note: NR/);
  assert.match(text, /mother spoke, wants offline/);
  assert.match(text, /REP: Focas/);
});

test('allocate: the newest call is funded first', () => {
  const long = (id, day) => ({ id, startedAt: new Date(day), transcriptLines: ['x'.repeat(9000)] });
  const log = [long('old', '2026-12-01'), long('mid', '2026-12-05'), long('new', '2026-12-10')];
  const caps = evidence.allocate(log, 12000);
  assert.ok(caps.get('new') >= caps.get('old'));
  assert.ok([...caps.values()].reduce((a, b) => a + b, 0) <= 12000 + 1500);
});

test('fingerprint: stable for the same inputs, moves when a note or the script changes', () => {
  const deal = { stage: 'Follow Up', outcome: 'open', pitched: true, pitchedDate: '2026-12-17', courseCategory: 'FS - 12' };
  const log = evidence.mergeLog(CALLS, NOTES);
  const a = evidence.fingerprint({ deal, log, scriptVersion: 's1', promptVersion: 'p1' });
  assert.equal(a, evidence.fingerprint({ deal, log, scriptVersion: 's1', promptVersion: 'p1' }));
  const edited = evidence.mergeLog(CALLS, [{ ...NOTES[0], note: 'mother agreed, pay tomorrow' }, NOTES[1]]);
  assert.notEqual(a, evidence.fingerprint({ deal, log: edited, scriptVersion: 's1', promptVersion: 'p1' }));
  assert.notEqual(a, evidence.fingerprint({ deal, log, scriptVersion: 's2', promptVersion: 'p1' }));
});

test('Bigin notes are read with GET only, across pages', async () => {
  biginGets.length = 0;
  biginPages = [
    { data: [{ id: '1', Description: 'note one', Call_Type: 'Outbound', Call_Duration: '02:00', Call_Start_Time: '2026-12-17T10:00:00+05:30' }], info: { more_records: true } },
    { data: [{ id: '2', Description: 'note two', Call_Type: 'Inbound', Call_Duration: '00:30' }], info: { more_records: false } },
  ];
  const r = await evidence.fetchBiginCallNotes('555');
  assert.equal(r.ok, true);
  assert.equal(r.notes.length, 2);
  assert.equal(r.notes[1].direction, 'inbound');
  assert.equal(r.notes[0].durationSec, 120);
  assert.equal(biginGets.length, 2);
  assert.ok(biginGets.every((p) => p.startsWith('/Contacts/555/Calls')));
});

// ─── the model call ─────────────────────────────────────────────────────────

function fakeSarvam(status, body) {
  const sent = [];
  global.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: status < 400, status, json: async () => body };
  };
  return sent;
}

test('review: one request, thinking off, normalised result', async () => {
  const sent = fakeSarvam(200, {
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(MODEL_OUT) } }],
    usage: { prompt_tokens: 5000, completion_tokens: 900 },
  });
  const r = await reviewer.review({ deal: { courseCategory: 'FS - 12', name: 'x' }, evidenceText: 'log', meter: () => {} });
  assert.equal(r.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].reasoning_effort, null);
  assert.equal(r.review.stages.find((s) => s.key === 'diagnosis').status, 'not_applicable');
  assert.equal(r.product, 'foundation_school');
  assert.ok(['complete', 'partial', 'incomplete', 'unverified'].includes(r.review.pitchCompletion));
});

test('review: broken JSON is asked once more; a provider fault is not', async () => {
  const answers = (list) => {
    let n = 0;
    global.fetch = async () => {
      const [status, content] = list[Math.min(n, list.length - 1)];
      n += 1;
      return { ok: status < 400, status, json: async () => (status < 400 ? { choices: [{ message: { content } }], usage: {} } : { error: { message: 'rate limit' } }) };
    };
    return () => n;
  };
  const go = () => reviewer.review({ deal: {}, evidenceText: 'log', meter: () => {} });
  let calls = answers([[200, '{"broken'], [200, JSON.stringify(MODEL_OUT)]]);
  assert.equal((await go()).ok, true);
  assert.equal(calls(), 2);
  calls = answers([[200, 'nonsense']]);
  assert.equal((await go()).ok, false);
  assert.equal(calls(), 2, 'never more than twice');
  calls = answers([[429, '']]);
  assert.equal((await go()).providerFault, true);
  assert.equal(calls(), 1);
});

test('review: a rate limit is a provider fault; garbage is not', async () => {
  fakeSarvam(429, { error: { message: 'rate limit' } });
  let r = await reviewer.review({ deal: {}, evidenceText: 'log', meter: () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.providerFault, true);

  fakeSarvam(200, { choices: [{ finish_reason: 'length', message: { content: 'I think the rep…' } }], usage: {} });
  r = await reviewer.review({ deal: {}, evidenceText: 'log', meter: () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.providerFault, false);
  assert.match(r.error, /unusable JSON/);
});
