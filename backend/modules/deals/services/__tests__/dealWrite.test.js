// Creating a deal and editing its pitch: validation, access, the exact record
// sent to Bigin, and what happens when Bigin says no.

const test = require('node:test');
const assert = require('node:assert/strict');

const { install, USERS, repLead } = require('./fakeBigin');
const state = install();
const fieldsSvc = require('../dealFields');
const { createDeal, updateDealPitch, isDate, latestToday, _resetUsersForTests } = require('../dealWrite');

const PHONE = '9164370691';
const TODAY = latestToday();
const YESTERDAY = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const FAR_FUTURE = '2099-01-01';

function reset(mutate) {
  state.reset();
  if (mutate) mutate(state.bigin);
  fieldsSvc._resetForTests();
  _resetUsersForTests();
}

// A distinct name per call: the duplicate guard (tested on its own below)
// would otherwise refuse the second identical create inside one test.
let seq = 0;
const base = (extra = {}) => ({ phoneKey: PHONE, dealName: `Deal ${(seq += 1)}`, stage: 'New', ...extra });
const lastWrite = () => state.writes[state.writes.length - 1];

// =============================================================================
// isDate
// =============================================================================

test('isDate: real calendar dates only', () => {
  for (const ok of ['2026-12-09', '2028-02-29', '2026-01-01']) assert.equal(isDate(ok), true, ok);
  for (const bad of ['2026-02-29', '2026-13-01', '2026-00-10', '09/12/2026', '2026-1-1', '2026-12-09T00:00', '', 'x']) {
    assert.equal(isDate(bad), false, bad);
  }
});

// =============================================================================
// createDeal — input validation (nothing reaches Bigin)
// =============================================================================

test('create: phoneKey must be exactly 10 digits', async () => {
  reset();
  for (const phoneKey of [undefined, '', '91643706', '+919164370691', '91643706911', 'abcdefghij']) {
    const r = await createDeal(USERS.rep, base({ phoneKey }));
    assert.equal(r.status, 400, String(phoneKey));
  }
  assert.equal(state.writes.length, 0);
});

test('create: deal name required, trimmed, capped, text only', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ dealName: '' }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ dealName: '    ' }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'x'.repeat(121) }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ dealName: { $gt: '' } }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ dealName: '  ' + 'x'.repeat(120) + '  ' }))).status, 201);
  assert.equal(lastWrite().record.Deal_Name, 'x'.repeat(120));
});

test('create: stage required and must belong to the Sale pipeline', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ stage: '' }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ stage: ['New'] }))).status, 400);
  const wrong = await createDeal(USERS.rep, base({ stage: 'Wrong Stage' })); // Sales Pipeline's stage
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.message, /not a stage in Sale/);
  assert.equal((await createDeal(USERS.rep, base({ stage: 'new' }))).status, 400); // exact spelling only
  assert.equal(state.writes.length, 0);
});

test('create: amount — blank is omitted, 0 is kept, junk is refused', async () => {
  reset();
  repLead(state);
  for (const bad of ['abc', -1, '-5', true, [5], { a: 1 }, 'Infinity']) {
    assert.equal((await createDeal(USERS.rep, base({ amount: bad }))).status, 400, JSON.stringify(bad));
  }
  await createDeal(USERS.rep, base({ amount: '   ' }));
  assert.equal('Amount' in lastWrite().record, false);
  await createDeal(USERS.rep, base({ amount: '' }));
  assert.equal('Amount' in lastWrite().record, false);
  await createDeal(USERS.rep, base({ amount: 0 }));
  assert.equal(lastWrite().record.Amount, 0);
  await createDeal(USERS.rep, base({ amount: '45000.50' }));
  assert.equal(lastWrite().record.Amount, 45000.5);
});

test('create: closing date validated; blank omitted', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ closingDate: '31/12/2026' }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ closingDate: '2026-02-30' }))).status, 400);
  await createDeal(USERS.rep, base({ closingDate: '' }));
  assert.equal('Closing_Date' in lastWrite().record, false);
  await createDeal(USERS.rep, base({ closingDate: '2027-01-15' })); // future closing date is normal
  assert.equal(lastWrite().record.Closing_Date, '2027-01-15');
});

test('create: description trimmed, capped, text only, omitted when blank', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ description: 'x'.repeat(2001) }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ description: 42 }))).status, 400);
  await createDeal(USERS.rep, base({ description: '   ' }));
  assert.equal('Description' in lastWrite().record, false);
  await createDeal(USERS.rep, base({ description: '  wants weekend batch  ' }));
  assert.equal(lastWrite().record.Description, 'wants weekend batch');
});

// =============================================================================
// createDeal — the pitch
// =============================================================================

test('create: pitched needs a date', async () => {
  reset();
  repLead(state);
  for (const pitchedDate of [undefined, null, '', '   ']) {
    const r = await createDeal(USERS.rep, base({ pitched: true, pitchedDate }));
    assert.equal(r.status, 400, String(pitchedDate));
  }
});

test('create: pitched must be a real boolean', async () => {
  reset();
  repLead(state);
  for (const pitched of ['true', 'yes', 1, 0]) {
    assert.equal((await createDeal(USERS.rep, base({ pitched, pitchedDate: TODAY }))).status, 400, String(pitched));
  }
});

test('create: pitched date — today and past accepted, future and malformed refused', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ pitched: true, pitchedDate: FAR_FUTURE }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ pitched: true, pitchedDate: '10-12-2026' }))).status, 400);
  assert.equal((await createDeal(USERS.rep, base({ pitched: true, pitchedDate: TODAY }))).status, 201);
  assert.equal((await createDeal(USERS.rep, base({ pitched: true, pitchedDate: YESTERDAY }))).status, 201);
  assert.equal(lastWrite().record.Pitched_Date, YESTERDAY);
});

test('create: not pitched — a stray date is dropped, not sent, not refused', async () => {
  reset();
  repLead(state);
  const r = await createDeal(USERS.rep, base({ pitched: false, pitchedDate: YESTERDAY }));
  assert.equal(r.status, 201);
  const rec = lastWrite().record;
  assert.equal(rec.Pitched, false);
  assert.equal('Pitched_Date' in rec, false);
});

test('create: pitched omitted entirely is sent as not pitched', async () => {
  reset();
  repLead(state);
  await createDeal(USERS.rep, base());
  assert.equal(lastWrite().record.Pitched, false);
});

test('create: course category must be a Bigin option (exact), blank is omitted', async () => {
  reset();
  repLead(state);
  const bad = await createDeal(USERS.rep, base({ courseCategory: 'FS - 13' }));
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /not a Course Category/);
  assert.equal((await createDeal(USERS.rep, base({ courseCategory: 'fs - 10' }))).status, 400);
  await createDeal(USERS.rep, base({ courseCategory: '' }));
  assert.equal('Course_Category' in lastWrite().record, false);
  await createDeal(USERS.rep, base({ courseCategory: 'FS - 10' }));
  assert.equal(lastWrite().record.Course_Category, 'FS - 10');
});

test('create: a multi-select Course Category is sent as an array', async () => {
  reset((b) => {
    b.fields.find((f) => f.api_name === 'Course_Category').data_type = 'multiselectpicklist';
  });
  repLead(state);
  await createDeal(USERS.rep, base({ courseCategory: 'FS - 11' }));
  assert.deepEqual(lastWrite().record.Course_Category, ['FS - 11']);
  await createDeal(USERS.rep, base({ courseCategory: '' }));
  assert.equal('Course_Category' in lastWrite().record, false);
});

test('create: a datetime Pitched Date gets an IST midnight', async () => {
  reset((b) => {
    b.fields.find((f) => f.api_name === 'Pitched_Date').data_type = 'datetime';
  });
  repLead(state);
  await createDeal(USERS.rep, base({ pitched: true, pitchedDate: YESTERDAY }));
  assert.equal(lastWrite().record.Pitched_Date, `${YESTERDAY}T00:00:00+05:30`);
});

// =============================================================================
// createDeal — the exact record Bigin receives
// =============================================================================

test('create: full record for a rep — Sale layout, owner, contact, every field', async () => {
  reset();
  repLead(state, { contactId: '1190292000001354003' });
  const r = await createDeal(
    USERS.rep,
    base({
      dealName: 'Aparna — FS 11',
      amount: 35000,
      closingDate: '2026-12-31',
      description: 'FS 11',
      pitched: true,
      pitchedDate: YESTERDAY,
      courseCategory: 'FS - 11',
    })
  );
  assert.equal(r.status, 201);
  assert.equal(r.body.zohoId, 'NEW1');
  assert.deepEqual(lastWrite(), {
    method: 'POST',
    module: 'Deals',
    record: {
      Deal_Name: 'Aparna — FS 11',
      Stage: 'New',
      Contact_Name: { id: '1190292000001354003' },
      Pitched: true,
      Pitched_Date: YESTERDAY,
      Course_Category: 'FS - 11',
      Owner: { id: 'U-REP' }, // matched case-insensitively (Rep@Focas.com)
      Closing_Date: '2026-12-31',
      Amount: 35000,
      Description: 'FS 11',
      Layout: { id: 'L2' }, // Sale — not L1 (Sales Pipeline)
    },
  });
});

test('create: Pipeline lookup and Sub_Pipeline are sent when Bigin has them', async () => {
  reset((b) => {
    b.fields.push({ api_name: 'Pipeline', field_label: 'Pipeline' });
    b.layouts[1].sections.push({ fields: [{ api_name: 'Sub_Pipeline', pick_list_values: [{ display_value: 'Sale Standard', actual_value: 'Sale Standard' }] }] });
  });
  repLead(state);
  await createDeal(USERS.rep, base());
  const rec = lastWrite().record;
  assert.deepEqual(rec.Pipeline, { id: 'L2' });
  assert.equal(rec.Sub_Pipeline, 'Sale Standard');
});

test('create: Bigin setup incomplete — refused before writing, naming what is missing', async () => {
  reset((b) => {
    b.fields = b.fields.filter((f) => f.api_name !== 'Pitched');
  });
  repLead(state);
  const r = await createDeal(USERS.rep, base());
  assert.equal(r.status, 500);
  assert.match(r.body.message, /missing: Pitched/);
  assert.equal(state.writes.length, 0);
});

test('create: Sale pipeline missing — refused, never falls back to another pipeline', async () => {
  reset((b) => {
    b.layouts = [b.layouts[0], b.layouts[2]];
  });
  repLead(state);
  const r = await createDeal(USERS.rep, base({ stage: 'Module Stage' }));
  assert.equal(r.status, 500);
  assert.match(r.body.message, /pipeline "Sale"/);
  assert.equal(state.writes.length, 0);
});

test('create: Bigin metadata unreachable — 503', async () => {
  reset((b) => {
    b.fieldsFail = true;
  });
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base())).status, 503);
});

// =============================================================================
// createDeal — access and ownership
// =============================================================================

test('create: a rep on a lead owned by someone else — 403, nothing written', async () => {
  reset();
  repLead(state, { owner: 'other@focas.com' });
  const r = await createDeal(USERS.rep, base());
  assert.equal(r.status, 403);
  assert.equal(state.writes.length, 0);
});

test('create: a rep on an UNASSIGNED lead — 403 (a deal is a claim on the lead)', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: null }];
  assert.equal((await createDeal(USERS.rep, base())).status, 403);
});

test('create: a rep with no owner email owns nothing — 403', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: null }];
  assert.equal((await createDeal(USERS.noEmail, base())).status, 403);
});

test('create: a rep owns the lead through a Task, a Deal or a Call', async () => {
  for (const seed of [
    (db) => {
      db.tasks = [{ body: { Owner: { email: 'REP@focas.com' }, Who_Id: { id: 'C-T', name: 'x' } } }];
    },
    (db) => {
      db.deals = [{ ownerEmail: 'rep@focas.com', contactId: 'C-D' }];
    },
    (db) => {
      db.calls = [{ ownerEmail: 'rep@focas.com' }];
      db.contacts = [{ zohoId: 'C-C', ownerEmail: null }];
    },
  ]) {
    reset();
    seed(state.db);
    assert.equal((await createDeal(USERS.rep, base())).status, 201);
  }
});

test('create: Task bodies stored as an array are read for owner and contact', async () => {
  reset();
  state.db.tasks = [{ body: [{ Subject: 'no owner' }, { Owner: { email: 'rep@focas.com' }, Who_Id: { id: 'C-ARR', name: 'x' } }] }];
  assert.equal((await createDeal(USERS.rep, base())).status, 201);
  assert.deepEqual(lastWrite().record.Contact_Name, { id: 'C-ARR' });
});

test('create: contact preference — mirrored contact, then a deal, then a task', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C-CONTACT', ownerEmail: 'rep@focas.com' }];
  state.db.deals = [{ ownerEmail: 'rep@focas.com', contactId: 'C-DEAL' }];
  await createDeal(USERS.rep, base());
  assert.deepEqual(lastWrite().record.Contact_Name, { id: 'C-CONTACT' });
});

test('create: no Bigin contact anywhere — 422', async () => {
  reset();
  state.db.calls = [{ ownerEmail: 'rep@focas.com' }]; // owns it, but no contact
  const r = await createDeal(USERS.rep, base());
  assert.equal(r.status, 422);
  assert.match(r.body.message, /no contact in Bigin/);
  assert.equal(state.writes.length, 0);
});

test('create: a rep whose email is not an active Bigin user — 422, not an ownerless deal', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'left@focas.com' }];
  const r = await createDeal(USERS.ghost, base());
  assert.equal(r.status, 422);
  assert.match(r.body.message, /left@focas.com/);
  assert.equal(state.writes.length, 0);
});

test('create: Bigin users endpoint down — a rep is refused rather than mis-owned', async () => {
  reset((b) => {
    b.usersFail = true;
  });
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'other@focas.com' }];
  _resetUsersForTests(); // cold: right after a restart, nothing cached
  assert.equal((await createDeal(USERS.other, base())).status, 422);
});

test('create: users list already cached — a brief users outage does not block reps', async () => {
  reset();
  repLead(state);
  _resetUsersForTests();
  assert.equal((await createDeal(USERS.rep, base())).status, 201); // warms the cache
  state.bigin.usersFail = true;
  assert.equal((await createDeal(USERS.rep, base())).status, 201);
  assert.deepEqual(lastWrite().record.Owner, { id: 'U-REP' });
});

test('create: a rep added to Bigin after the cache loaded is found (unknown email refetches)', async () => {
  reset();
  _resetUsersForTests();
  repLead(state);
  await createDeal(USERS.rep, base()); // cache now holds the three default users
  state.bigin.users.push({ id: 'U-NEW', email: 'left@focas.com' });
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'left@focas.com' }];
  assert.equal((await createDeal(USERS.ghost, base())).status, 201);
  assert.deepEqual(lastWrite().record.Owner, { id: 'U-NEW' });
});

test('create: an admin on any lead — the deal goes to the lead owner', async () => {
  reset();
  repLead(state, { owner: 'other@focas.com' });
  assert.equal((await createDeal(USERS.admin, base())).status, 201);
  assert.deepEqual(lastWrite().record.Owner, { id: 'U-OTHER' });
});

test('create: an admin on an unowned lead — the admin owns it', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: null }];
  await createDeal(USERS.admin, base());
  assert.deepEqual(lastWrite().record.Owner, { id: 'U-BOSS' });
});

test('create: an admin whose owner has no Bigin user — sent without Owner (Bigin assigns)', async () => {
  reset();
  state.db.contacts = [{ zohoId: 'C1', ownerEmail: 'left@focas.com' }];
  const r = await createDeal(USERS.admin, base());
  assert.equal(r.status, 201);
  assert.equal('Owner' in lastWrite().record, false);
});

// =============================================================================
// createDeal — Bigin's answer
// =============================================================================

test('create: Bigin rejects — 502 with Bigin\'s reason, nothing mirrored', async () => {
  reset((b) => {
    b.writeResult = () => ({ ok: false, error: 'invalid data — Stage' });
  });
  repLead(state);
  const r = await createDeal(USERS.rep, base());
  assert.equal(r.status, 502);
  assert.match(r.body.message, /invalid data — Stage/);
  assert.equal(state.upserts.length, 0);
});

test('create: success is mirrored locally with the pitch, as a dashboard deal', async () => {
  reset();
  repLead(state);
  state.bigin.records.NEW1 = {
    id: 'NEW1',
    Deal_Name: 'Aparna — FS 11',
    Stage: 'New',
    Contact_Name: { id: 'C1', name: 'Aparna' },
    Owner: { id: 'U-REP', email: 'rep@focas.com', name: 'Rep' },
    Pitched: true,
    Pitched_Date: YESTERDAY,
    Course_Category: 'FS - 11',
  };
  const r = await createDeal(USERS.rep, base({ pitched: true, pitchedDate: YESTERDAY, courseCategory: 'FS - 11' }));
  assert.equal(r.status, 201);
  const doc = state.upserts[0];
  assert.equal(doc.zohoId, 'NEW1');
  assert.equal(doc.source, 'dashboard');
  assert.equal(doc.pitched, true);
  assert.equal(doc.pitchedDate, YESTERDAY);
  assert.equal(doc.courseCategory, 'FS - 11');
  assert.equal(doc.ownerEmail, 'rep@focas.com');
});

test('create: Bigin accepted but the read-back failed — still 201 (the deal exists), deal null', async () => {
  reset();
  repLead(state);
  const r = await createDeal(USERS.rep, base());
  assert.equal(r.status, 201);
  assert.equal(r.body.deal, null);
});

// =============================================================================
// updateDealPitch
// =============================================================================

function withDeal(doc) {
  state.db.dealById['123'] = { ownerEmail: 'rep@focas.com', pitched: null, pitchedDate: null, courseCategory: null, ...doc };
}

test('edit: bad ids and empty bodies are refused', async () => {
  reset();
  withDeal();
  for (const id of ['', 'abc', '12a', '../x', undefined]) {
    assert.equal((await updateDealPitch(USERS.rep, id, { pitched: false })).status, 400, String(id));
  }
  assert.equal((await updateDealPitch(USERS.rep, '123', {})).status, 400);
  assert.equal((await updateDealPitch(USERS.rep, '123', { stage: 'Won', amount: 1 })).status, 400); // only pitch fields
  assert.equal(state.writes.length, 0);
});

test('edit: unknown deal — 404', async () => {
  reset();
  assert.equal((await updateDealPitch(USERS.rep, '999', { pitched: false })).status, 404);
});

test("edit: a rep on someone else's deal — 403; on an ownerless deal — 403", async () => {
  reset();
  withDeal({ ownerEmail: 'other@focas.com' });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 403);
  withDeal({ ownerEmail: null });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 403);
  withDeal({ ownerEmail: null });
  assert.equal((await updateDealPitch(USERS.noEmail, '123', { pitched: false })).status, 403);
  assert.equal(state.writes.length, 0);
});

test('edit: owner match is case-insensitive; an admin edits anything', async () => {
  reset();
  withDeal({ ownerEmail: 'REP@FOCAS.COM' });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 200);
  withDeal({ ownerEmail: 'other@focas.com' });
  assert.equal((await updateDealPitch(USERS.admin, '123', { pitched: false })).status, 200);
});

test('edit: mark pitched with a date — exactly those fields go to Bigin', async () => {
  reset();
  withDeal();
  const r = await updateDealPitch(USERS.rep, '123', { pitched: true, pitchedDate: YESTERDAY });
  assert.equal(r.status, 200);
  assert.deepEqual(lastWrite(), {
    method: 'PUT',
    module: 'Deals',
    record: { Pitched: true, Pitched_Date: YESTERDAY, id: '123' },
  });
});

test('edit: mark pitched without a date — refused unless the deal already has one', async () => {
  reset();
  withDeal({ pitched: false });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: true })).status, 400);
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: true, pitchedDate: '' })).status, 400);
  withDeal({ pitched: false, pitchedDate: YESTERDAY });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: true })).status, 200);
});

test('edit: clearing the date of a pitched deal — refused', async () => {
  reset();
  withDeal({ pitched: true, pitchedDate: YESTERDAY });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitchedDate: null })).status, 400);
});

test('edit: changing only the date of a pitched deal', async () => {
  reset();
  withDeal({ pitched: true, pitchedDate: '2026-11-01' });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitchedDate: YESTERDAY })).status, 200);
  assert.deepEqual(lastWrite().record, { Pitched_Date: YESTERDAY, id: '123' });
});

test('edit: a date on an un-pitched deal — refused ("tick Pitched first")', async () => {
  reset();
  withDeal({ pitched: false });
  const r = await updateDealPitch(USERS.rep, '123', { pitchedDate: YESTERDAY });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Tick "Pitched"/);
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false, pitchedDate: YESTERDAY })).status, 400);
});

test('edit: unticking pitched clears the date in Bigin', async () => {
  reset();
  withDeal({ pitched: true, pitchedDate: YESTERDAY });
  await updateDealPitch(USERS.rep, '123', { pitched: false });
  assert.deepEqual(lastWrite().record, { Pitched: false, Pitched_Date: null, id: '123' });
});

test('edit: future and malformed dates refused', async () => {
  reset();
  withDeal({ pitched: true, pitchedDate: YESTERDAY });
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitchedDate: FAR_FUTURE })).status, 400);
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitchedDate: '2026-02-30' })).status, 400);
  assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: 'true', pitchedDate: YESTERDAY })).status, 400);
});

test('edit: course only — works even on a deal ticked in Bigin with no date', async () => {
  reset();
  withDeal({ pitched: true, pitchedDate: null });
  const r = await updateDealPitch(USERS.rep, '123', { courseCategory: 'FS - 12' });
  assert.equal(r.status, 200);
  assert.deepEqual(lastWrite().record, { Course_Category: 'FS - 12', id: '123' });
});

test('edit: clearing the course sends null', async () => {
  reset();
  withDeal({ courseCategory: 'FS - 10' });
  await updateDealPitch(USERS.rep, '123', { courseCategory: '' });
  assert.deepEqual(lastWrite().record, { Course_Category: null, id: '123' });
});

test('edit: a course Bigin has retired — the deal\'s own value is still accepted, others are not', async () => {
  reset();
  withDeal({ courseCategory: 'FS - 9 (old)' });
  assert.equal((await updateDealPitch(USERS.rep, '123', { courseCategory: 'FS - 9 (old)', pitched: false })).status, 200);
  assert.equal((await updateDealPitch(USERS.rep, '123', { courseCategory: 'FS - 8 (old)' })).status, 400);
});

test('edit: Bigin rejects — 502, the local copy untouched', async () => {
  reset((b) => {
    b.writeResult = () => ({ ok: false, error: 'record locked' });
  });
  withDeal();
  const r = await updateDealPitch(USERS.rep, '123', { pitched: false });
  assert.equal(r.status, 502);
  assert.match(r.body.message, /record locked/);
  assert.equal(state.upserts.length, 0);
});

test('edit: deal deleted in Bigin — 410, and it leaves the dashboard now', async () => {
  const prune = require('../dealPrune');
  const real = prune.removeDeals;
  const removed = [];
  prune.removeDeals = async (ids) => removed.push(...ids);
  try {
    reset((b) => {
      b.writeResult = () => ({ ok: false, error: 'the id given seems to be invalid' });
      b.deleted = ['123'];
    });
    withDeal();
    const r = await updateDealPitch(USERS.rep, '123', { pitched: false });
    assert.equal(r.status, 410);
    assert.match(r.body.message, /deleted in Bigin/);
    assert.deepEqual(removed, ['123']);
    assert.equal(state.upserts.length, 0, 'not re-mirrored');

    // Bigin refuses but the deal still exists → an ordinary 502, nothing removed.
    reset((b) => {
      b.writeResult = () => ({ ok: false, error: 'record locked' });
      b.records['123'] = { id: '123', Deal_Name: 'Still here' };
    });
    withDeal();
    assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 502);

    // The existence check itself fails → proves nothing: 502, nothing removed.
    reset((b) => {
      b.writeResult = () => ({ ok: false, error: 'timeout' });
    });
    withDeal();
    assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 502);
    assert.deepEqual(removed, ['123']);
  } finally {
    prune.removeDeals = real;
  }
});

test('edit: Bigin not configured — 503, nothing written', async () => {
  reset();
  withDeal();
  const zoho = require('../../../../services/zoho');
  zoho.isConfigured = () => false;
  try {
    assert.equal((await updateDealPitch(USERS.rep, '123', { pitched: false })).status, 503);
    assert.equal(state.writes.length, 0);
  } finally {
    zoho.isConfigured = () => true;
  }
});

// =============================================================================
// Duplicate protection
// =============================================================================

test('dup: the same deal again within the window — 409 with the existing id, one Bigin write', async () => {
  reset();
  repLead(state);
  const first = await createDeal(USERS.rep, base({ dealName: 'Same' }));
  assert.equal(first.status, 201);
  const again = await createDeal(USERS.rep, base({ dealName: '  same  ' })); // case/space-insensitive
  assert.equal(again.status, 409);
  assert.equal(again.body.zohoId, first.body.zohoId);
  assert.equal(state.writes.length, 1);
});

test('dup: a different name or stage on the same lead is a real second deal', async () => {
  reset();
  repLead(state);
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'A' }))).status, 201);
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'B' }))).status, 201);
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'A', stage: 'Pitched' }))).status, 201);
});

test('dup: a double submit while the first is in flight — exactly one reaches Bigin', async () => {
  reset();
  repLead(state);
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  state.bigin.writeResult = async (record) => {
    await gate; // Bigin is slow
    return { ok: true, id: 'SLOW1' };
  };
  const p1 = createDeal(USERS.rep, base({ dealName: 'X' }));
  const p2 = createDeal(USERS.rep, base({ dealName: 'Y' })); // even another name: same lead, in flight
  await new Promise((r) => setImmediate(r));
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  assert.equal(state.writes.length, 1);
});

test('dup: a REJECTED create is not remembered — fixing and retrying works', async () => {
  reset();
  repLead(state);
  state.bigin.writeResult = () => ({ ok: false, error: 'invalid data — Stage' });
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'Retry' }))).status, 502);
  state.bigin.writeResult = () => ({ ok: true, id: 'OK1' });
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'Retry' }))).status, 201);
});

test('dup: a create that THROWS still releases the in-flight lock', async () => {
  reset();
  repLead(state);
  state.bigin.writeResult = () => {
    throw new Error('socket hang up');
  };
  await assert.rejects(createDeal(USERS.rep, base({ dealName: 'T' })), /socket hang up/);
  state.bigin.writeResult = () => ({ ok: true, id: 'OK2' });
  assert.equal((await createDeal(USERS.rep, base({ dealName: 'T' }))).status, 201);
});

test('audit: creates and edits are logged with who did it — never a token', async () => {
  reset();
  repLead(state);
  const lines = [];
  const original = console.info;
  console.info = (line) => lines.push(line);
  try {
    await createDeal(USERS.rep, base({ dealName: 'Logged', pitched: true, pitchedDate: YESTERDAY, courseCategory: 'FS - 10' }));
    state.db.dealById['123'] = { ownerEmail: 'rep@focas.com', pitched: true, pitchedDate: YESTERDAY, courseCategory: 'FS - 10' };
    await updateDealPitch(USERS.rep, '123', { courseCategory: 'FS - 11' });
  } finally {
    console.info = original;
  }
  assert.match(lines[0], /\[deals\] created .*"by":"rep@focas.com".*"pitched":true.*"courseCategory":"FS - 10"/);
  assert.match(lines[1], /\[deals\] pitch-updated .*"zohoId":"123".*"from":\{.*"FS - 10".*"to":\{"courseCategory":"FS - 11"\}/);
});
