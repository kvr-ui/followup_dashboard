// The production facts found by running the setup check against the real
// Bigin account on 2026-12-10, each pinned by a test:
//   - /users answers "invalid oauth scope" -> owners are resolved from records
//   - records carry Layout {id,name} AND `Pipeline: "Sale Standard"` (a string,
//     not in /settings/fields) -> that exact value is sent back on create
//   - Sale's mandatory fields are Deal_Name, Stage, Contact_Name

const test = require('node:test');
const assert = require('node:assert/strict');

const { install, USERS } = require('./fakeBigin');
let state = install();
const fieldsSvc = require('../dealFields');
const ownerResolver = require('../ownerResolver');
const { createDeal } = require('../dealWrite');
const { _resetUsersForTests } = require('../dealWrite');
const { upsertDeal } = require('../../../calls/services/dealStore');
const { fromBiginRecord } = require('../../../leads/services/contactStore');

const SALE = { id: 'L2', name: 'Sale', display_label: 'Sale' };
const saleDeal = (owner, extra = {}) => ({
  id: `D${Math.random()}`,
  Deal_Name: 'x',
  Stage: 'New',
  Layout: SALE,
  Pipeline: 'Sale Standard',
  Owner: owner,
  ...extra,
});

let listRows = [];
function prodLikeBigin() {
  state = install(); // a fresh fake per test: nothing leaks between them
  state.bigin.usersFail = true; // the production token lacks ZohoBigin.users.READ
  listRows = [];
  const zoho = require('../../../../services/zoho');
  const base = zoho.apiGet;
  zoho.apiGet = async (path) => {
    if (path.startsWith('/Deals?')) {
      state.gets.push(path);
      return { ok: true, json: { data: listRows } };
    }
    if (path.startsWith('/Contacts/')) {
      state.gets.push(path);
      const c = state.bigin.contactRecords && state.bigin.contactRecords[path.split('/')[2]];
      return c ? { ok: true, json: { data: [c] } } : { ok: false, error: 'not found' };
    }
    return base(path);
  };
  fieldsSvc._resetForTests();
  _resetUsersForTests();
}


// ---- Pipeline value ----------------------------------------------------------

test('the Pipeline value is learned from a real Sale record and sent verbatim', async () => {
  prodLikeBigin();
  listRows = [
    { ...saleDeal({}), Layout: { id: 'L1', name: 'Sales Pipeline' }, Pipeline: 'Sales Pipeline Standard' },
    saleDeal({}),
  ];
  const meta = await fieldsSvc.getDealFields();
  assert.equal(meta.pipeline.pipelineValue, 'Sale Standard'); // not the other layout's
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'rep@focas.com', ownerId: 'U-REP' }];
  const r = await createDeal(USERS.rep, { phoneKey: '9164370691', dealName: 'P1', stage: 'New' });
  assert.equal(r.status, 201);
  const rec = state.writes[0].record;
  assert.deepEqual(rec.Layout, { id: 'L2' });
  assert.equal(rec.Pipeline, 'Sale Standard');
});

test('no recent record in the layout: only Layout is sent', async () => {
  prodLikeBigin();
  listRows = [];
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'rep@focas.com', ownerId: 'U-REP' }];
  await createDeal(USERS.rep, { phoneKey: '9164370691', dealName: 'P2', stage: 'New' });
  const rec = state.writes[0].record;
  assert.deepEqual(rec.Layout, { id: 'L2' });
  assert.equal('Pipeline' in rec, false);
});

test('a Pipeline value that is not a string (or blank) is never sent', async () => {
  prodLikeBigin();
  listRows = [saleDeal({}, { Pipeline: { id: 'x' } }), saleDeal({}, { Pipeline: '  ' })];
  const meta = await fieldsSvc.getDealFields();
  assert.equal(meta.pipeline.pipelineValue, null);
});

// ---- Owner resolution with /users refused --------------------------------------

test('owner from the mirror (Deal.ownerId) — no Bigin call at all beyond /users', async () => {
  prodLikeBigin();
  state.db.deals = [{ ownerEmail: 'rep@focas.com', ownerId: 'U-FROM-DEAL' }];
  assert.equal(await ownerResolver.resolveOwnerId('REP@focas.com'), 'U-FROM-DEAL');
  assert.equal(state.gets.filter((p) => p.startsWith('/Contacts') || p.startsWith('/Deals?')).length, 0);
});

test('owner from the mirror (Contact.ownerId)', async () => {
  prodLikeBigin();
  state.db.contacts = [{ ownerEmail: 'rep@focas.com', ownerId: 'U-FROM-CONTACT' }];
  assert.equal(await ownerResolver.resolveOwnerId('rep@focas.com'), 'U-FROM-CONTACT');
});

test("owner from the lead's own Bigin contact record", async () => {
  prodLikeBigin();
  state.bigin.contactRecords = { C9: { id: 'C9', Owner: { id: 'U-LIVE', email: 'Rep@Focas.com' } } };
  assert.equal(await ownerResolver.resolveOwnerId('rep@focas.com', { contactId: 'C9' }), 'U-LIVE');
});

test('owner from recent deals, when nothing else knows', async () => {
  prodLikeBigin();
  listRows = [saleDeal({ id: 'U-RECENT', email: 'rep@focas.com' })];
  assert.equal(await ownerResolver.resolveOwnerId('rep@focas.com'), 'U-RECENT');
});

test('a contact owned by someone ELSE never gives this rep that owner id', async () => {
  prodLikeBigin();
  state.bigin.contactRecords = { C9: { id: 'C9', Owner: { id: 'U-OTHER', email: 'other@focas.com' } } };
  assert.equal(await ownerResolver.resolveOwnerId('rep@focas.com', { contactId: 'C9' }), null);
});

test('/users refused once is not asked again on every click', async () => {
  prodLikeBigin();
  state.db.deals = [{ ownerEmail: 'rep@focas.com', ownerId: 'U1' }];
  await ownerResolver.resolveOwnerId('rep@focas.com');
  ownerResolver._resetForTests();
  state.gets.length = 0;
  // fresh cache but /users refused moments ago in a real process:
  await ownerResolver.resolveOwnerId('rep@focas.com');
  const before = state.gets.filter((p) => p.startsWith('/users')).length;
  await ownerResolver.resolveOwnerId('other@focas.com');
  await ownerResolver.resolveOwnerId('third@focas.com');
  const after = state.gets.filter((p) => p.startsWith('/users')).length;
  assert.equal(after, before, 'no further /users calls after a refusal');
});

test('an unknown email scans recent deals at most once per TTL', async () => {
  prodLikeBigin();
  listRows = [];
  for (let i = 0; i < 5; i += 1) assert.equal(await ownerResolver.resolveOwnerId('nobody@focas.com'), null);
  assert.equal(state.gets.filter((p) => p.startsWith('/Deals?')).length, 1);
});

test('end to end with /users refused: a rep creates, owned by the id from their contact', async () => {
  prodLikeBigin();
  state.db.contacts = [{ zohoId: 'C5', ownerEmail: 'rep@focas.com' }]; // mirror has no ownerId yet
  state.bigin.contactRecords = { C5: { id: 'C5', Owner: { id: 'U-REP-LIVE', email: 'rep@focas.com' } } };
  const r = await createDeal(USERS.rep, { phoneKey: '9164370691', dealName: 'E2E', stage: 'New' });
  assert.equal(r.status, 201);
  assert.deepEqual(state.writes[0].record.Owner, { id: 'U-REP-LIVE' });
});

test('end to end with /users refused and no source anywhere: the rep gets a 422, nothing written', async () => {
  prodLikeBigin();
  state.db.contacts = [{ zohoId: 'C5', ownerEmail: 'rep@focas.com' }];
  const r = await createDeal(USERS.rep, { phoneKey: '9164370691', dealName: 'E2E-2', stage: 'New' });
  assert.equal(r.status, 422);
  assert.equal(state.writes.length, 0);
});

// ---- owner ids are stored on sync ------------------------------------------------

test('a synced deal stores its owner id; a payload without one leaves it alone', async () => {
  prodLikeBigin();
  await upsertDeal({ ...saleDeal({ id: 'U-7', email: 'rep@focas.com' }), Up_Scale: null, Installment: null, Pitched: false }, 'poll');
  assert.equal(state.upserts[0].ownerId, 'U-7');
  await upsertDeal({ ...saleDeal({ email: 'rep@focas.com' }), Up_Scale: null, Installment: null, Pitched: false }, 'poll');
  assert.equal('ownerId' in state.upserts[1], false);
});

test('a synced contact stores its owner id only when Bigin sent one', () => {
  assert.equal(fromBiginRecord({ id: 'C1', Owner: { id: 'U-8', email: 'a@b.c' } }).ownerId, 'U-8');
  assert.equal('ownerId' in fromBiginRecord({ id: 'C1', Owner: { email: 'a@b.c' } }), false);
});
