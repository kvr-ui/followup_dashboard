// A Bigin deal message, from the raw payload to what is stored: a closing date or
// amount the message lacks (or garbles) comes from the deal record, never blanked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { install } = require('./fakeBigin');
const state = install();
const fieldsSvc = require('../dealFields');
const { upsertDeal } = require('../../../calls/services/dealStore');
const { normalizeDealPayload } = require('../../../calls/controllers/callWebhookController');

const RECORD = {
  id: 'D1', Deal_Name: 'G1 - WB', Stage: 'Closed with Sale', Closing_Date: '2026-07-09', Amount: 10000,
  Pitched: false, Up_Scale: null, Installment: null, Reasons: null,
};

test.beforeEach(() => {
  state.reset();
  fieldsSvc._resetForTests();
  state.bigin.records.D1 = { ...RECORD };
});

async function receive(extra, { biginDown = false } = {}) {
  if (biginDown) delete state.bigin.records.D1;
  // Zoho Flow's flat shape.
  await upsertDeal(
    normalizeDealPayload({
      deal_id: 'D1', deal_name: 'G1 - WB', stage: 'Closed with Sale', contact_id: 'C1',
      owner_id: 'U-REP', owner_email: 'rep@focas.com', ...extra,
    }),
    'webhook'
  );
  const doc = state.upserts[state.upserts.length - 1];
  return { date: 'closingDate' in doc ? doc.closingDate : 'kept', amount: 'amount' in doc ? doc.amount : 'kept', outcome: doc.outcome };
}

const FROM_RECORD = { date: '2026-07-09', amount: 10000, outcome: 'won' };

test('missing, empty, null or unreadable: read from the record', async () => {
  for (const extra of [
    {},
    { closing_date: '', amount: '' },
    { closing_date: null, amount: null },
    { closing_date: 'Jul 9, 2026', amount: '10,000' },
    { closing_date: '09/07/2026', amount: '₹10000' },
  ]) {
    assert.deepEqual(await receive(extra), FROM_RECORD, JSON.stringify(extra));
  }
});

test('values the message does carry are used, a real zero included', async () => {
  assert.deepEqual(await receive({ closing_date: '2026-08-01', amount: '25000.50' }), { date: '2026-08-01', amount: 25000.5, outcome: 'won' });
  assert.deepEqual(await receive({ closing_date: '2026-08-01T00:00:00+05:30', amount: 0 }), { date: '2026-08-01', amount: 0, outcome: 'won' });
  assert.equal((await receive({ closing_date: '2026-08-01', amount: '0' })).amount, 0);
});

test('one missing: only that one comes from the record', async () => {
  assert.deepEqual(await receive({ amount: 500 }), { date: '2026-07-09', amount: 500, outcome: 'won' });
  assert.deepEqual(await receive({ closing_date: '2026-08-01' }), { date: '2026-08-01', amount: 10000, outcome: 'won' });
});

test('Bigin down: what is stored is kept, what the message carried is saved', async () => {
  assert.deepEqual(await receive({}, { biginDown: true }), { date: 'kept', amount: 'kept', outcome: 'won' });
  assert.deepEqual(await receive({ closing_date: 'Jul 9', amount: '10,000' }, { biginDown: true }), { date: 'kept', amount: 'kept', outcome: 'won' });
  assert.deepEqual(await receive({ closing_date: '2026-08-01', amount: 7 }, { biginDown: true }), { date: '2026-08-01', amount: 7, outcome: 'won' });
});

test('no date in Bigin either: stored as no date', async () => {
  state.bigin.records.D1 = { ...RECORD, Closing_Date: null, Amount: null };
  assert.deepEqual(await receive({}), { date: null, amount: 0, outcome: 'won' });
});

test('open and lost deals follow the same rule', async () => {
  assert.deepEqual(await receive({ stage: 'New Lead' }), { ...FROM_RECORD, outcome: 'open' });
  assert.deepEqual(await receive({ stage: 'Closed without Sale' }), { ...FROM_RECORD, outcome: 'lost' });
});
