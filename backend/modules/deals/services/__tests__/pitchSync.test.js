// The mirror's pitch fields catch up with Bigin — and nothing else moves.
const test = require('node:test');
const assert = require('node:assert');

const zoho = require('../../../../services/zoho');
const Deal = require('../../../calls/models/Deal');
const dealStore = require('../../../calls/services/dealStore');
const dealFields = require('../dealFields');
const leadList = require('../../../leads/services/leadList');

let s;
function install() {
  s = { pages: [], fail: null, skipped: false, deals: [], writes: [], upserts: [], invalidated: 0, gets: [] };
  zoho.isConfigured = () => !s.skipped;
  zoho.apiGet = async (path) => {
    s.gets.push(path);
    const page = Number(/[?&]page=(\d+)/.exec(path)[1]);
    if (page === s.fail) return { ok: false, error: 'boom' };
    return { ok: true, json: { data: s.pages[page - 1] || [], info: { more_records: page < s.pages.length } } };
  };
  dealFields.pitchApiNames = async () => ({ pitched: 'Pitched', pitchedDate: 'Pitched_Date', courseCategory: 'Course_Category' });
  Deal.find = (filter) => ({ lean: async () => s.deals.filter((d) => filter.zohoId.$in.includes(d.zohoId)) });
  Deal.bulkWrite = async (ops) => {
    for (const op of ops) {
      s.writes.push(op.updateOne);
      Object.assign(s.deals.find((d) => d.zohoId === op.updateOne.filter.zohoId), op.updateOne.update.$set);
    }
    return { modifiedCount: ops.length };
  };
  dealStore.upsertDeal = async (row) => s.upserts.push(row.id);
  leadList.invalidateLeadListCache = () => (s.invalidated += 1);
}
const { syncPitchFields } = require('../pitchSync');

const row = (id, pitched, date = null, course = null, extra = {}) => ({
  id, Deal_Name: `D${id}`, Pitched: pitched, Pitched_Date: date, Course_Category: course, ...extra,
});

test('copies a pitch the mirror missed; leaves matching deals alone', async () => {
  install();
  s.pages = [[row('1', true, '2026-12-08', 'FS - 11'), row('2', true, '2026-12-01', 'FS - 12')]];
  s.deals = [{ zohoId: '1' }, { zohoId: '2', pitched: true, pitchedDate: '2026-12-01', courseCategory: 'FS - 12' }];
  const r = await syncPitchFields();
  assert.deepStrictEqual(r.changed.map((c) => c.zohoId), ['1']);
  assert.deepStrictEqual(s.deals[0], { zohoId: '1', pitched: true, pitchedDate: '2026-12-08', courseCategory: 'FS - 11' });
  assert.strictEqual(r.updated, 1);
  assert.strictEqual(s.invalidated, 1);
  // only the three pitch fields are written — Modified_Time etc. untouched
  assert.deepStrictEqual(Object.keys(s.writes[0].update.$set).sort(), ['courseCategory', 'pitched', 'pitchedDate']);
});

test('an unticked pitch and a changed date or course are corrected too', async () => {
  install();
  s.pages = [[row('1', false), row('2', true, '2026-12-09', 'FS - 12'), row('3', true, '2026-12-01', ['A', 'B'])]];
  s.deals = [
    { zohoId: '1', pitched: true, pitchedDate: '2026-12-01', courseCategory: 'X' },
    { zohoId: '2', pitched: true, pitchedDate: '2026-12-01', courseCategory: 'FS - 12' },
    { zohoId: '3', pitched: true, pitchedDate: '2026-12-01', courseCategory: 'A' },
  ];
  const r = await syncPitchFields();
  assert.strictEqual(r.changed.length, 3);
  assert.deepStrictEqual(s.deals[0], { zohoId: '1', pitched: false, pitchedDate: null, courseCategory: null });
  assert.strictEqual(s.deals[1].pitchedDate, '2026-12-09');
  assert.strictEqual(s.deals[2].courseCategory, 'A, B');
});

test('a payload without the Pitched key never erases what we have', async () => {
  install();
  s.pages = [[{ id: '1', Deal_Name: 'no field' }]];
  s.deals = [{ zohoId: '1', pitched: true, pitchedDate: '2026-12-01', courseCategory: 'FS - 11' }];
  const r = await syncPitchFields();
  assert.strictEqual(r.changed.length, 0);
  assert.strictEqual(s.writes.length, 0);
  assert.strictEqual(s.invalidated, 0);
});

test('a pitched deal missing from the mirror is upserted; an unpitched one is not', async () => {
  install();
  s.pages = [[row('9', true, '2026-12-10'), row('8', false)]];
  const r = await syncPitchFields();
  assert.deepStrictEqual(s.upserts, ['9']);
  assert.deepStrictEqual(r.missing.map((m) => m.zohoId), ['9']);
});

test('reads every page; dry run writes nothing', async () => {
  install();
  s.pages = [[row('1', true)], [row('2', true)], [row('3', true)]];
  s.deals = [{ zohoId: '1' }, { zohoId: '2' }, { zohoId: '3' }];
  const r = await syncPitchFields({ dryRun: true });
  assert.strictEqual(s.gets.length, 3);
  assert.strictEqual(r.listed, 3);
  assert.strictEqual(r.changed.length, 3);
  assert.strictEqual(s.writes.length, 0);
  assert.strictEqual(s.invalidated, 0);
});

test('a failed page throws before anything is written', async () => {
  install();
  s.pages = [[row('1', true)], [row('2', true)]];
  s.deals = [{ zohoId: '1' }];
  s.fail = 2;
  await assert.rejects(syncPitchFields(), /boom/);
  assert.strictEqual(s.writes.length, 0);
});

test('skipped when Zoho is not configured', async () => {
  install();
  s.skipped = true;
  assert.deepStrictEqual(await syncPitchFields(), { skipped: true });
  assert.strictEqual(s.gets.length, 0);
});
