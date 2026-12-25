// A Bigin read that fails must never erase what an earlier sync stored: the
// fields it would have supplied are left out of the update.

const test = require('node:test');
const assert = require('node:assert/strict');

const { install } = require('./fakeBigin');
const state = install();
const zoho = require('../../../../services/zoho');
const fieldsSvc = require('../dealFields');
const { upsertDeal } = require('../../../calls/services/dealStore');

const contactOk = zoho.getContact;
test.beforeEach(() => {
  state.reset();
  fieldsSvc._resetForTests();
  zoho.getContact = contactOk;
});

// What Zoho Flow sends: no custom fields, no products, no owner email.
const webhook = (extra = {}) => ({
  id: 'D1',
  Deal_Name: 'Deal',
  Stage: 'Closed with Sale',
  Contact_Name: { id: 'C1', name: 'Aparna' },
  Owner: { id: 'U-NEW' },
  ...extra,
});
const stored = () => state.upserts[state.upserts.length - 1];
const has = (k) => k in stored();

test('record read fails: products, instalment, up-scale and owner are left alone', async () => {
  await upsertDeal(webhook(), 'webhook');
  for (const k of ['products', 'installment', 'upScale', 'ownerEmail', 'ownerName']) {
    assert.equal(has(k), false, k);
  }
  assert.equal(stored().outcome, 'won'); // what the payload did say is still written
  assert.equal(stored().lostReason, null); // a won deal has no loss reason
});

test('record read fails on a lost deal: the loss reason is left alone', async () => {
  await upsertDeal(webhook({ Stage: 'Closed without Sale' }), 'webhook');
  assert.equal(has('lostReason'), false);
});

test('record read fails: fields the payload DID carry are still written', async () => {
  await upsertDeal(webhook({ Installment: 0, Up_Scale: '-None-', Owner: { id: 'U-R', email: 'Rep@Focas.com', name: 'Rep' } }), 'poll');
  assert.equal(stored().installment, 0);
  assert.equal(stored().upScale, null);
  assert.equal(stored().ownerEmail, 'rep@focas.com');
  assert.equal(has('products'), false);
});

test('record read works and the fields are empty in Bigin: they ARE cleared', async () => {
  state.bigin.records.D1 = webhook({ Installment: null, Up_Scale: null, Associated_Products: [] });
  await upsertDeal(webhook(), 'webhook');
  assert.equal(stored().installment, null);
  assert.deepEqual(stored().products, []);
});

test('contact read fails: the stored phone survives', async () => {
  zoho.getContact = async () => ({ ok: false, error: 'rate limited' });
  state.db.dealById.D1 = { zohoId: 'D1', contactId: 'C1' };
  await upsertDeal(webhook(), 'webhook');
  assert.equal(has('contactPhone'), false);
  assert.equal(has('contactPhoneKey'), false);
});

test("contact read fails after the deal moved to another contact: the old person's phone goes", async () => {
  zoho.getContact = async () => ({ ok: false, error: 'rate limited' });
  state.db.dealById.D1 = { zohoId: 'D1', contactId: 'C-OLD' };
  await upsertDeal(webhook(), 'webhook');
  assert.equal(stored().contactPhone, null);
  assert.equal(stored().contactPhoneKey, null);
});

test('contact read works and has no phone: the phone is cleared', async () => {
  zoho.getContact = async () => ({ ok: true, name: 'Aparna', phone: null });
  await upsertDeal(webhook(), 'webhook');
  assert.equal(stored().contactPhone, null);
});
