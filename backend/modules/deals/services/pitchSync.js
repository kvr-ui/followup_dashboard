// Bring the mirror's Pitched / Pitched Date / Course Category level with Bigin.
//
// The deal poll re-reads a deal only when its Bigin Modified_Time moves past the
// poll cursor. Deals synced before the mirror stored the pitch fields (the
// release of 2026-12-10) — or ticked during an outage of the poll — keep a copy
// without them until someone edits the deal again, so the Pitches page and the
// Leads filters undercount (veera: 13 pitched in Bigin, 3 on the dashboard).
//
// Bigin's Deals list carries the custom fields, so one read of the whole list
// (about 45 pages) is enough: compare the three fields on every deal and $set
// only those that differ. Modified_Time is left alone so the open-deal resync
// keeps its meaning. A pitched deal the mirror has never seen is upserted whole.

const Deal = require('../../calls/models/Deal');
const zoho = require('../../../services/zoho');
const dealStore = require('../../calls/services/dealStore');
const dealFields = require('./dealFields');

const FIELDS = ['pitched', 'pitchedDate', 'courseCategory'];
const MAX_PAGES = Number(process.env.PITCH_SYNC_MAX_PAGES || 200);

const norm = (v) => (v === undefined ? null : v);

async function fetchAllDeals() {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const r = await zoho.apiGet(`/Deals?per_page=200&page=${page}`);
    if (!r.ok) throw new Error(r.error || `Failed to fetch deals page ${page}`);
    const data = (r.json && r.json.data) || [];
    rows.push(...data);
    if (!data.length || !r.json.info || !r.json.info.more_records) break;
  }
  return rows;
}

/**
 * @param {{dryRun?: boolean, rows?: object[]}} [options] rows: Bigin's whole deal list, if already read
 * @returns {{skipped, listed, changed: [{zohoId,name,from,to}], missing: [{zohoId,name}], updated, upserted}}
 */
async function syncPitchFields({ dryRun = false, rows = null } = {}) {
  if (!zoho.isConfigured()) return { skipped: true };

  const names = await dealFields.pitchApiNames();
  if (!rows) rows = await fetchAllDeals();

  const byId = new Map();
  for (const row of rows) {
    if (!row || !row.id) continue;
    // A payload without the Pitched key says nothing — never erase on silence.
    const pitch = dealStore.pitchFrom(row, names);
    if (pitch) byId.set(String(row.id), { row, pitch });
  }

  const ids = [...byId.keys()];
  const have = ids.length
    ? await Deal.find({ zohoId: { $in: ids } }, { zohoId: 1, name: 1, pitched: 1, pitchedDate: 1, courseCategory: 1 }).lean()
    : [];
  const known = new Map(have.map((d) => [String(d.zohoId), d]));

  const changed = [];
  const missing = [];
  for (const [id, { row, pitch }] of byId) {
    const mine = known.get(id);
    if (!mine) {
      if (pitch.pitched === true) missing.push({ zohoId: id, name: row.Deal_Name || null, row });
      continue;
    }
    if (FIELDS.some((f) => norm(mine[f]) !== norm(pitch[f]))) {
      const from = {};
      for (const f of FIELDS) from[f] = norm(mine[f]);
      changed.push({ zohoId: id, name: mine.name || row.Deal_Name || null, from, to: pitch });
    }
  }

  let updated = 0;
  let upserted = 0;
  if (!dryRun) {
    if (changed.length) {
      const r = await Deal.bulkWrite(
        changed.map((c) => ({ updateOne: { filter: { zohoId: c.zohoId }, update: { $set: c.to } } })),
        { ordered: false }
      );
      updated = (r && (r.modifiedCount ?? r.nModified)) || 0;
    }
    for (const m of missing) {
      await dealStore.upsertDeal(m.row, 'poll');
      upserted += 1;
    }
    if (changed.length || missing.length) {
      require('../../leads/services/leadList').invalidateLeadListCache();
    }
  }

  return {
    skipped: false,
    listed: rows.length,
    changed: changed.map(({ zohoId, name, from, to }) => ({ zohoId, name, from, to })),
    missing: missing.map(({ zohoId, name }) => ({ zohoId, name })),
    updated,
    upserted,
  };
}

module.exports = { syncPitchFields, fetchAllDeals };
