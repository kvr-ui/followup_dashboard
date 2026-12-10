// Deals deleted in Bigin leave the mirror — and only those.
const test = require('node:test');
const assert = require('node:assert');

const zoho = require('../../../../services/zoho');
const Deal = require('../../../calls/models/Deal');
const Call = require('../../../calls/models/Call');
const SyncState = require('../../../../models/SyncState');
const dealStore = require('../../../calls/services/dealStore');
const leadList = require('../../../leads/services/leadList');
const funnel = require('../../../leads/services/funnel');
const journeyCache = require('../../../calls/services/journeyCache');
const { pruneDeletedDeals, fetchDeletedDeals, removeDeals } = require('../dealPrune');

const q = (rows) => {
  const o = { sort: () => o, lean: () => Promise.resolve(rows), then: (a, b) => Promise.resolve(rows).then(a, b) };
  return o;
};
const matchIn = (val, cond) => (cond && cond.$in ? cond.$in.includes(val) : val === cond);

let s;
function install() {
  s = {
    pages: [], // Bigin's deleted list, one array per page (newest first)
    pageFail: null, // page number that errors
    skipped: false,
    gets: [],
    deals: [],
    calls: [],
    cursor: null,
    commits: [],
    tagged: [],
    invalidated: 0,
  };
  zoho.apiGet = async (path) => {
    s.gets.push(path);
    if (s.skipped) return { ok: false, skipped: true };
    const page = Number(/[?&]page=(\d+)/.exec(path)[1]);
    if (page === s.pageFail) return { ok: false, error: 'boom' };
    const data = s.pages[page - 1] || [];
    return { ok: true, json: { data, info: { more_records: page < s.pages.length } } };
  };
  Deal.find = (filter) =>
    q(
      s.deals.filter(
        (d) =>
          (!filter.zohoId || matchIn(d.zohoId, filter.zohoId)) &&
          (!filter.contactPhoneKey || matchIn(d.contactPhoneKey, filter.contactPhoneKey)) &&
          (!filter.outcome || matchIn(d.outcome, filter.outcome))
      )
    );
  Deal.deleteMany = async (filter) => {
    const before = s.deals.length;
    s.deals = s.deals.filter((d) => !matchIn(d.zohoId, filter.zohoId));
    return { deletedCount: before - s.deals.length };
  };
  const tagOf = (filter) => (c) => c.deal && matchIn(c.deal.id, filter['deal.id']);
  Call.find = (filter) => q(s.calls.filter(tagOf(filter)));
  Call.updateMany = async (filter, upd) => {
    const hit = s.calls.filter(tagOf(filter));
    for (const c of hit) Object.assign(c, upd.$set);
    return { modifiedCount: hit.length };
  };
  SyncState.findOne = () => q(s.cursor ? { job: 'dealDeletes', lastModified: s.cursor } : null);
  SyncState.findOneAndUpdate = async (filter, doc) => {
    s.commits.push(doc);
    s.cursor = doc.lastModified;
  };
  dealStore.tagCallsForDeal = async (d) => {
    s.tagged.push(d.zohoId);
    const hit = s.calls.filter((c) => c.phoneKeys.includes(d.contactPhoneKey));
    for (const c of hit) Object.assign(c, { deal: { id: d.zohoId }, outcome: d.outcome, isClosedWon: d.outcome === 'won' });
    return hit.length;
  };
  leadList.invalidateLeadListCache = () => (s.invalidated += 1);
  funnel.invalidateFunnelCache = () => {};
  journeyCache.invalidate = () => {};
}

const del = (id, time, name = `Deal ${id}`) => ({
  id,
  display_name: name,
  deleted_time: time,
  type: 'recycle',
  deleted_by: { name: 'Admin' },
});

test.beforeEach(install);

test('removes exactly the deals Bigin lists as deleted', async () => {
  s.deals = [
    { zohoId: 'D1', contactPhoneKey: '9000000001', outcome: 'open' },
    { zohoId: 'D2', contactPhoneKey: '9000000002', outcome: 'open' },
  ];
  s.pages = [[del('D1', '2026-12-10T15:17:43+05:30'), del('GONE-LONG-AGO', '2026-12-01T10:00:00+05:30')]];
  const r = await pruneDeletedDeals();
  assert.deepStrictEqual(r.deleted.map((d) => d.zohoId), ['D1']);
  assert.deepStrictEqual(s.deals.map((d) => d.zohoId), ['D2']);
  assert.strictEqual(r.listed, 2);
  assert.ok(s.invalidated >= 1, 'lead list cache invalidated');
  assert.strictEqual(s.commits.length, 1);
});

test('nothing deleted in Bigin → nothing removed, no cache churn', async () => {
  s.deals = [{ zohoId: 'D1' }];
  s.pages = [[]];
  const r = await pruneDeletedDeals();
  assert.strictEqual(r.deleted.length, 0);
  assert.strictEqual(s.deals.length, 1);
  assert.strictEqual(s.invalidated, 0);
  assert.strictEqual(s.commits.length, 1, 'cursor still advances');
});

test('dry run reports but changes nothing and keeps the cursor', async () => {
  s.deals = [{ zohoId: 'D1', outcome: 'won' }];
  s.pages = [[del('D1', '2026-12-10T10:00:00+05:30')]];
  const r = await pruneDeletedDeals({ dryRun: true });
  assert.deepStrictEqual(r.deleted.map((d) => d.zohoId), ['D1']);
  assert.strictEqual(s.deals.length, 1);
  assert.strictEqual(s.commits.length, 0);
});

test('a failed page throws: nothing removed, cursor not advanced', async () => {
  s.deals = [{ zohoId: 'D1' }];
  s.pages = [[del('D1', '2026-12-10T10:00:00+05:30')], [del('D9', '2026-12-09T10:00:00+05:30')]];
  s.pageFail = 2;
  await assert.rejects(pruneDeletedDeals(), /boom/);
  assert.strictEqual(s.deals.length, 1);
  assert.strictEqual(s.commits.length, 0);
});

test('Zoho not configured → skipped', async () => {
  s.skipped = true;
  assert.deepStrictEqual(await pruneDeletedDeals(), { skipped: true });
  assert.strictEqual(s.commits.length, 0);
});

test('reads EVERY page — Bigin lists recycle bin first, then permanent, so time order cannot be trusted', async () => {
  // As Bigin really returns it: recycle (newest-first), THEN permanent — a
  // brand-new permanent deletion sits on the last page behind old recycle rows.
  s.pages = [
    [del('R1', '2026-12-10T10:00:00Z'), del('R2', '2026-10-01T10:00:00Z')],
    [del('R3', '2026-06-01T10:00:00Z')],
    [{ ...del('P-NEW', '2026-12-10T11:00:00Z'), type: 'permanent', display_name: null, deleted_by: null }],
  ];
  s.deals = [{ zohoId: 'P-NEW' }, { zohoId: 'R3' }, { zohoId: 'KEEP' }];
  const r = await pruneDeletedDeals();
  assert.strictEqual(s.gets.length, 3);
  assert.deepStrictEqual(r.deleted.map((d) => d.zohoId).sort(), ['P-NEW', 'R3']);
  assert.deepStrictEqual(s.deals.map((d) => d.zohoId), ['KEEP']);
});

test('the list is read in full on every run, not just since the last one', async () => {
  s.cursor = new Date('2026-12-10T12:00:00Z');
  s.deals = [{ zohoId: 'OLD' }]; // e.g. re-added by a late webhook long after its deletion
  s.pages = [[del('OLD', '2026-06-01T00:00:00Z')]];
  assert.strictEqual((await pruneDeletedDeals()).deleted.length, 1);
});

test('an empty deleted list (Bigin answers 204 → {}) and junk rows are harmless', async () => {
  zoho.apiGet = async () => ({ ok: true, json: {} });
  s.deals = [{ zohoId: 'D1' }];
  const r = await pruneDeletedDeals();
  assert.strictEqual(r.listed, 0);
  assert.strictEqual(s.deals.length, 1);

  install();
  s.deals = [{ zohoId: 'D1' }];
  s.pages = [[null, {}, { id: null }, { id: 1190292000001359392 }, del('D1', null)]];
  const r2 = await pruneDeletedDeals();
  assert.strictEqual(r2.listed, 2, 'numeric id kept as a string; rows without an id dropped');
  assert.deepStrictEqual(s.deals, [], 'a row without deleted_time still removes the deal');
});

test('more_records but an empty page stops the loop (no endless paging)', async () => {
  zoho.apiGet = async (path) => {
    s.gets.push(path);
    return { ok: true, json: { data: [], info: { more_records: true } } };
  };
  await pruneDeletedDeals();
  assert.strictEqual(s.gets.length, 1);
});

test('the page cap keeps what was read instead of failing', async () => {
  zoho.apiGet = async (path) => {
    s.gets.push(path);
    const n = s.gets.length;
    return { ok: true, json: { data: [del(`X${n}`, '2026-12-01T00:00:00Z')], info: { more_records: true } } };
  };
  const got = await fetchDeletedDeals();
  assert.strictEqual(got.length, 50);
  assert.strictEqual(s.gets.length, 50);
});

test('a deal edited in Bigin AFTER its deletion time was restored — kept, not flip-flopped', async () => {
  s.deals = [
    { zohoId: 'RESTORED', modifiedTime: new Date('2026-12-10T12:00:00Z') },
    { zohoId: 'GONE', modifiedTime: new Date('2026-12-01T12:00:00Z') },
    { zohoId: 'NO-TIME' },
  ];
  s.pages = [[
    del('RESTORED', '2026-12-10T10:00:00Z'),
    del('GONE', '2026-12-10T10:00:00Z'),
    del('NO-TIME', '2026-12-10T10:00:00Z'),
  ]];
  const r = await pruneDeletedDeals();
  assert.deepStrictEqual(r.restored.map((d) => d.zohoId), ['RESTORED']);
  assert.deepStrictEqual(r.deleted.map((d) => d.zohoId).sort(), ['GONE', 'NO-TIME']);
  assert.deepStrictEqual(s.deals.map((d) => d.zohoId), ['RESTORED']);
});

test('IST deletion times compare correctly against UTC modified times', async () => {
  // 15:17:43 IST = 09:47:43 UTC. Modified 09:47:00 UTC is BEFORE the delete.
  s.deals = [{ zohoId: 'D', modifiedTime: new Date('2026-12-10T09:47:00Z') }];
  s.pages = [[del('D', '2026-12-10T15:17:43+05:30')]];
  assert.strictEqual((await pruneDeletedDeals()).deleted.length, 1);
});

test('a deleted closed deal un-tags its calls; another closed deal re-tags them', async () => {
  s.deals = [
    { zohoId: 'WON-DELETED', contactPhoneKey: '9000000001', outcome: 'won', modifiedTime: new Date('2026-12-10') },
    { zohoId: 'LOST-KEPT', contactPhoneKey: '9000000001', outcome: 'lost', modifiedTime: new Date('2026-11-01') },
    { zohoId: 'WON-OTHER', contactPhoneKey: '9000000002', outcome: 'won' },
  ];
  s.calls = [
    { _id: 'c1', phoneKeys: ['9000000001'], deal: { id: 'WON-DELETED' }, outcome: 'won', isClosedWon: true },
    { _id: 'c2', phoneKeys: ['9000000002'], deal: { id: 'WON-OTHER' }, outcome: 'won', isClosedWon: true },
  ];
  const r = await removeDeals(['WON-DELETED']);
  assert.strictEqual(r.untagged, 1);
  assert.deepStrictEqual(s.tagged, ['LOST-KEPT']);
  assert.deepStrictEqual(s.calls[0].deal, { id: 'LOST-KEPT' });
  assert.strictEqual(s.calls[0].outcome, 'lost');
  assert.strictEqual(s.calls[0].isClosedWon, false);
  assert.deepStrictEqual(s.calls[1].deal, { id: 'WON-OTHER' }, 'other leads untouched');
});

test('a deleted closed deal with no other closed deal leaves the calls untagged', async () => {
  s.deals = [{ zohoId: 'W', contactPhoneKey: '9000000001', outcome: 'won' }];
  s.calls = [{ phoneKeys: ['9000000001'], deal: { id: 'W' }, outcome: 'won', isClosedWon: true }];
  await removeDeals(['W']);
  assert.strictEqual(s.calls[0].deal, null);
  assert.strictEqual(s.calls[0].outcome, null);
  assert.strictEqual(s.calls[0].isClosedWon, false);
  assert.deepStrictEqual(s.tagged, []);
});

test('ids the mirror never had are ignored; duplicates are fine', async () => {
  s.deals = [{ zohoId: 'D1' }];
  const r = await removeDeals(['X', 'Y', 'X']);
  assert.strictEqual(r.deleted.length, 0);
  assert.strictEqual(s.deals.length, 1);
  assert.deepStrictEqual(await removeDeals([]), { deleted: [], restored: [], untagged: 0, retagged: 0 });
});
