// The read side: every way a deal reaches the mirror (webhook, poll, the
// dashboard's own write) must store the pitch correctly — and must never wipe
// a stored pitch just because Bigin was briefly unreadable.

const test = require('node:test');
const assert = require('node:assert/strict');

const { install } = require('./fakeBigin');
const state = install();
const fieldsSvc = require('../dealFields');
const { upsertDeal } = require('../../../calls/services/dealStore');

test.beforeEach(() => {
  state.reset();
  fieldsSvc._resetForTests();
});

// The poll and the record read carry every field; the webhook only the mapped ones.
const webhook = (extra = {}) => ({
  id: 'D1',
  Deal_Name: 'Deal',
  Stage: 'New',
  Contact_Name: { id: 'C1', name: 'Aparna' },
  Owner: { id: 'U-REP', email: 'rep@focas.com', name: 'Rep' },
  ...extra,
});
const full = (extra = {}) => webhook({ Up_Scale: null, Installment: null, Reasons: null, Closing_Date: null, Amount: 0, ...extra });

const stored = () => state.upserts[state.upserts.length - 1];

test('webhook without the pitch fields: the record is read and the pitch stored', async () => {
  state.bigin.records.D1 = full({ Pitched: true, Pitched_Date: '2026-12-09', Course_Category: 'FS - 11' });
  await upsertDeal(webhook(), 'webhook');
  assert.ok(state.gets.includes('/Deals/D1'));
  const doc = stored();
  assert.equal(doc.pitched, true);
  assert.equal(doc.pitchedDate, '2026-12-09');
  assert.equal(doc.courseCategory, 'FS - 11');
});

test('poll record that carries the pitch: stored without an extra read for it', async () => {
  await upsertDeal(full({ Pitched: false, Pitched_Date: null, Course_Category: '-None-' }), 'poll');
  assert.equal(state.gets.filter((p) => p.startsWith('/Deals/')).length, 0);
  const doc = stored();
  assert.equal(doc.pitched, false);
  assert.equal(doc.pitchedDate, null);
  assert.equal(doc.courseCategory, null); // "-None-" is not a course
});

test('record read FAILS: the pitch is left out of the update, so a stored pitch survives', async () => {
  // no state.bigin.records.D1 -> the read fails
  await upsertDeal(webhook(), 'webhook');
  const doc = stored();
  assert.equal('pitched' in doc, false);
  assert.equal('pitchedDate' in doc, false);
  assert.equal('courseCategory' in doc, false);
});

test('record read succeeds but the account has no Pitched field: nothing written either', async () => {
  state.bigin.records.D1 = full(); // no Pitched key at all
  await upsertDeal(webhook(), 'webhook');
  assert.equal('pitched' in stored(), false);
});

test('value shapes: string booleans, datetime dates, multi-select arrays, blanks', async () => {
  const cases = [
    [{ Pitched: 'true' }, { pitched: true }],
    [{ Pitched: 'false' }, { pitched: false }],
    [{ Pitched: null }, { pitched: null }],
    [{ Pitched: true, Pitched_Date: '2026-12-09T00:00:00+05:30' }, { pitchedDate: '2026-12-09' }],
    [{ Pitched: true, Pitched_Date: 'garbage' }, { pitchedDate: null }],
    [{ Pitched: true, Course_Category: ['FS - 10', 'FS - 11'] }, { courseCategory: 'FS - 10, FS - 11' }],
    [{ Pitched: true, Course_Category: [] }, { courseCategory: null }],
    [{ Pitched: true, Course_Category: '  ' }, { courseCategory: null }],
  ];
  for (const [fields, want] of cases) {
    state.upserts.length = 0;
    await upsertDeal(full(fields), 'poll');
    for (const [k, v] of Object.entries(want)) assert.deepEqual(stored()[k], v, JSON.stringify(fields));
  }
});

test('custom API names resolved from Bigin are the ones read', async () => {
  state.bigin.fields.find((f) => f.api_name === 'Pitched_Date').api_name = 'Pitched_Date1';
  fieldsSvc._resetForTests();
  await upsertDeal(full({ Pitched: true, Pitched_Date1: '2026-12-01' }), 'poll');
  assert.equal(stored().pitchedDate, '2026-12-01');
});

test('metadata down: the sync still runs on the default names', async () => {
  state.bigin.fieldsFail = true;
  fieldsSvc._resetForTests();
  await upsertDeal(full({ Pitched: true, Pitched_Date: '2026-12-02', Course_Category: 'FS - 12' }), 'poll');
  const doc = stored();
  assert.equal(doc.pitched, true);
  assert.equal(doc.courseCategory, 'FS - 12');
});

test('the rest of the deal is unaffected by the pitch work', async () => {
  await upsertDeal(full({ Pitched: true, Amount: 25000, Stage: 'Closed with Sale' }), 'poll');
  const doc = stored();
  assert.equal(doc.amount, 25000);
  assert.equal(doc.outcome, 'won');
  assert.equal(doc.ownerEmail, 'rep@focas.com');
});

test('webhook without closing date and amount: both come from the deal record', async () => {
  state.bigin.records.D1 = full({ Stage: 'Closed with Sale', Closing_Date: '2026-07-09', Amount: 10000 });
  await upsertDeal(webhook({ Stage: 'Closed with Sale' }), 'webhook');
  assert.equal(stored().closingDate, '2026-07-09');
  assert.equal(stored().amount, 10000);
});

test('closing date and amount are left alone when the record cannot be read', async () => {
  await upsertDeal(webhook({ Stage: 'Closed with Sale' }), 'webhook');
  assert.equal('closingDate' in stored(), false);
  assert.equal('amount' in stored(), false);
});

test('Bigin saying "no closing date" still clears it', async () => {
  await upsertDeal(full({ Pitched: false }), 'poll');
  assert.equal(stored().closingDate, null);
  assert.equal(stored().amount, 0);
});
