// Drop deals from our Bigin mirror that were deleted in Bigin.
//
// The deal webhook and the 15-minute poll only ever see deals that still exist
// (the poll asks for "modified since"), so a deal deleted in Bigin stayed on the
// lead page, in the Leads list, the Funnel, Reports … forever.
//
// Bigin keeps a list of deleted records (GET /Deals/deleted — recycle bin and
// permanently deleted). We read that list and remove exactly those ids. Unlike
// the contact prune (which diffs a full listing and so needs a safety limit),
// nothing here is inferred from absence: a bad or partial read can only delete
// fewer rows, never a real one.
//
// Calls are tagged with their CLOSED deal (deal / outcome / isClosedWon, see
// dealStore.tagCallsForDeal). Those tags are cleared for a deleted deal, and the
// lead's calls are re-tagged from any other closed deal it still has.
//
// Restoring a deal from Bigin's recycle bin takes it off the deleted list; it
// comes back on its next edit or (open deals) the nightly open-deal re-sync.

const Deal = require('../../calls/models/Deal');
const Call = require('../../calls/models/Call');
const SyncState = require('../../../models/SyncState');
const zoho = require('../../../services/zoho');

const JOB = 'dealDeletes';
const MAX_PAGES = Number(process.env.DEAL_DELETED_MAX_PAGES || 50); // 10k deletions

/**
 * Every deal on Bigin's deleted list. Read IN FULL on every run: Bigin lists the
 * recycle bin first and the permanently deleted after it (each newest-first), so
 * the list as a whole is not in time order and no page can be skipped. It is one
 * page today (22 deletions) — a cheap call every 15 minutes.
 *
 * Resolves null when Zoho is not configured; throws on a failed page. Past
 * MAX_PAGES it keeps what was read (removing fewer deals is the safe side).
 *
 * @returns {Promise<{id, name, deletedTime, deletedBy}[] | null>}
 */
async function fetchDeletedDeals() {
  const out = new Map();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const r = await zoho.apiGet(`/Deals/deleted?type=all&per_page=200&page=${page}`);
    if (r.skipped) return null;
    if (!r.ok) throw new Error(r.error || `Deleted deals page ${page} failed`);

    // An empty list (or a page past the end) comes back as 204 → json {}.
    const rows = (r.json && Array.isArray(r.json.data) && r.json.data) || [];
    for (const d of rows) {
      if (!d || !d.id) continue;
      out.set(String(d.id), {
        id: String(d.id),
        name: d.display_name || null,
        deletedTime: d.deleted_time || null,
        deletedBy: (d.deleted_by && d.deleted_by.name) || null,
      });
    }

    const info = (r.json && r.json.info) || {};
    if (!info.more_records || !rows.length) return [...out.values()];
  }
  console.warn(`[deal prune] deleted list still had more after ${MAX_PAGES} pages — kept what was read`);
  return [...out.values()];
}

/**
 * A deal Bigin edited AFTER the time it says the deal was deleted has been
 * restored (and the poll brought it back) — keep it, or the prune and the poll
 * would take turns removing and re-adding it.
 */
function restoredAfter(deal, deletedTime) {
  const del = deletedTime ? Date.parse(deletedTime) : NaN;
  const mod = deal.modifiedTime ? new Date(deal.modifiedTime).getTime() : NaN;
  return Number.isFinite(del) && Number.isFinite(mod) && mod > del;
}

/**
 * Remove the given Bigin deal ids from the mirror and fix the calls they tagged.
 * Exported separately so it is testable without Zoho.
 *
 * @returns {{ deleted: object[], untagged: number, retagged: number }}
 */
async function removeDeals(ids, { dryRun = false, deletedAt = {} } = {}) {
  const want = [...new Set((ids || []).map(String))];
  if (!want.length) return { deleted: [], restored: [], untagged: 0, retagged: 0 };

  const found = await Deal.find(
    { zohoId: { $in: want } },
    { zohoId: 1, name: 1, contactPhoneKey: 1, outcome: 1, ownerEmail: 1, modifiedTime: 1 }
  ).lean();
  const restored = found.filter((d) => restoredAfter(d, deletedAt[d.zohoId]));
  const present = found.filter((d) => !restored.includes(d));
  if (!present.length || dryRun) return { deleted: present, restored, untagged: 0, retagged: 0 };

  const gone = present.map((d) => d.zohoId);
  await Deal.deleteMany({ zohoId: { $in: gone } });

  // Calls the deleted deals had tagged: which leads were they on?
  const tagged = await Call.find({ 'deal.id': { $in: gone } }, { phoneKeys: 1 }).lean();
  let untagged = 0;
  if (tagged.length) {
    const r = await Call.updateMany(
      { 'deal.id': { $in: gone } },
      { $set: { deal: null, outcome: null, isClosedWon: false } }
    );
    untagged = r.modifiedCount != null ? r.modifiedCount : tagged.length;
  }

  // Re-tag from any closed deal the lead still has (the newest wins, as it would
  // have on the original sync). Required lazily — dealStore pulls in Zoho/fields.
  const keys = new Set(present.map((d) => d.contactPhoneKey).filter(Boolean));
  for (const c of tagged) for (const k of c.phoneKeys || []) keys.add(k);
  let retagged = 0;
  if (untagged && keys.size) {
    const { tagCallsForDeal } = require('../../calls/services/dealStore');
    const remaining = await Deal.find({
      contactPhoneKey: { $in: [...keys] },
      outcome: { $in: ['won', 'lost'] },
    })
      .sort({ modifiedTime: 1 })
      .lean();
    for (const d of remaining) retagged += await tagCallsForDeal(d);
  }

  // Everything that reads deals caches them.
  require('../../leads/services/leadList').invalidateLeadListCache();
  require('../../leads/services/funnel').invalidateFunnelCache();
  require('../../calls/services/journeyCache').invalidate();

  return { deleted: present, restored, untagged, retagged };
}

/**
 * Read Bigin's whole deleted list and remove those deals from the mirror.
 * Records the run in SyncState (for status checks) only when it succeeds.
 *
 * @returns {{ skipped?: true, listed, deleted, restored, untagged, retagged }}
 */
async function pruneDeletedDeals({ dryRun = false } = {}) {
  const startedAt = new Date();
  const listed = await fetchDeletedDeals();
  if (!listed) return { skipped: true };

  const deletedAt = Object.fromEntries(listed.map((d) => [d.id, d.deletedTime]));
  const r = await removeDeals(listed.map((d) => d.id), { dryRun, deletedAt });
  if (!dryRun) {
    await SyncState.findOneAndUpdate(
      { job: JOB },
      { job: JOB, lastModified: startedAt, lastRunAt: new Date() },
      { upsert: true, setDefaultsOnInsert: true }
    );
    for (const d of r.deleted) {
      const why = listed.find((l) => l.id === d.zohoId) || {};
      console.info(
        `[deal prune] removed ${JSON.stringify({
          zohoId: d.zohoId,
          name: d.name,
          phoneKey: d.contactPhoneKey,
          outcome: d.outcome,
          deletedBy: why.deletedBy || null,
          deletedTime: why.deletedTime || null,
        })}`
      );
    }
  }
  return { listed: listed.length, ...r };
}

module.exports = { pruneDeletedDeals, fetchDeletedDeals, removeDeals, JOB };
