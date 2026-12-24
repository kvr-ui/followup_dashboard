// Pull instant-form leads from Meta into MetaLead.
//
// Leads are the odd one out: Meta exposes them per LEAD FORM, not per ad account,
// so there is nothing to enumerate from the account itself. The form ids come from
// the environment:
//
//   META_PAGE_ID        a Facebook Page id; every lead form on it is discovered,
//                       so a new form is picked up without a config change
//   META_LEAD_FORM_IDS  comma-separated form ids — synced as well, and the
//                       fallback when discovery fails
//
// Set neither and the lead stage FAILS, visibly, in the sync history. It used to
// be skipped as "success, 0 leads", which hid that production had stopped
// receiving leads from 12 to 24 Dec 2026. The campaign/spend half of the sync is
// unaffected: syncAll treats the lead stage as best-effort.
//
// `phoneKey` IS written here, by the linker's `phoneFromFieldData` — the single
// implementation that owns this normalisation for both lead sources. It used to be
// deferred to the one-shot backfill, which meant every lead synced after that run
// arrived with no key and was permanently unmatchable from the Task side, since
// `leadLinker.candidatesForTask` joins on exactly this field.
//
// After the leads land, Bigin contacts with no campaign are filled from them
// (contactCampaigns) — LeadChain stopped stamping the campaign on 2026-11-22.
const MetaCampaign = require('../models/MetaCampaign');
const MetaLead = require('../models/MetaLead');
const meta = require('./metaClient');
const { keepIfKnown, loadKnownIds } = require('./syncHelpers');
const { phoneFromFieldData, linkLead } = require('./leadLinker');
const { fillContactCampaigns } = require('./contactCampaigns');

const orNull = (v) => (v == null || v === '' ? null : String(v));

/** The form's display name, or null — a name is cosmetic, never worth failing for. */
async function formNameFor(formId, knownName) {
  if (knownName) return knownName;
  try {
    const form = await meta.getLeadForm(formId);
    return orNull(form && form.name);
  } catch (err) {
    console.warn(`[ads sync] lead form ${formId}: name lookup failed:`, err.message);
    return null;
  }
}

/**
 * Fetch every lead for one lead form and upsert it. Returns the count.
 * @param {string} formId
 * @param {string|null} [knownName] the form's name, when discovery already read it
 * @param {string[]} [newIds] collects the ids of leads seen for the FIRST time
 * @param {number} [sinceMs] only leads submitted after this time (default: all)
 */
async function syncLeads(formId, knownName, newIds, sinceMs) {
  const leads = await meta.getLeads(formId, { sinceMs });
  if (!leads.length) return 0;

  const knownCampaigns = await loadKnownIds(MetaCampaign);
  const formName = leads.length ? await formNameFor(formId, knownName) : null;

  if (leads.length) {
    const res = await MetaLead.bulkWrite(
      leads.map((lead) => {
        const set = {
          createdTime: lead.createdTime,
          // adId is left as Meta sent it: a lead can outlive the ad that
          // produced it, and losing the id would lose the attribution.
          adId: lead.adId,
          formId: lead.formId,
          campaignId: keepIfKnown(lead.campaignId, knownCampaigns),
          fieldData: lead.fieldData,
        };

        // Display names: only written when Meta sent one, so a thinner re-read
        // never blanks a name already stored.
        const names = {
          adName: orNull(lead.adName),
          adsetId: orNull(lead.adsetId),
          adsetName: orNull(lead.adsetName),
          campaignName: orNull(lead.campaignName),
          formName,
        };
        for (const [k, v] of Object.entries(names)) if (v) set[k] = v;

        // Only ever write a real key. A form with no usable number must not get
        // an explicit null, and a re-sync returning thinner fieldData than the
        // first must not erase a key we already derived.
        const key = phoneFromFieldData(lead.fieldData);
        if (key) set.phoneKey = key;

        return {
          updateOne: { filter: { _id: lead.id }, update: { $set: set }, upsert: true },
        };
      }),
      { ordered: false }
    );
    if (newIds) newIds.push(...upsertedIdsOf(res));
  }

  // Meta only serves a form's last 90 days of leads, so an older lead stored
  // before names were kept is never re-read — give it the form's name here.
  if (formName) {
    await MetaLead.updateMany({ formId: String(formId), formName: null }, { $set: { formName } });
  }

  return leads.length;
}

/** The `_id`s a bulkWrite inserted (not updated), across driver result shapes. */
function upsertedIdsOf(res) {
  const ids = (res && (res.upsertedIds || (res.result && res.result.upserted))) || {};
  // Mongoose/driver: { index: id }; older raw result: [{ index, _id }].
  const values = Array.isArray(ids) ? ids.map((u) => u._id) : Object.values(ids);
  return values.filter((id) => id != null).map(String);
}

/**
 * Link each NEW Meta lead to its follow-up Task, the way a web form fill is
 * linked the moment it arrives (webLeadController -> linkLead). Without this a
 * returning lead's Task kept pointing at their OLD form until Bigin next touched
 * the Task, so the lead page showed the old campaign.
 *
 * linkLead applies the linker's own rules: newest submission wins, and a phone
 * shared by two contacts links neither. One lead failing never stops the rest.
 * Returns how many leads were linked.
 */
async function linkNewLeads(ids) {
  if (!ids.length) return 0;
  const leads = await MetaLead.find(
    { _id: { $in: ids }, phoneKey: { $ne: null } },
    { _id: 1, phoneKey: 1, fieldData: 1, createdTime: 1 }
  ).lean();

  let linked = 0;
  for (const lead of leads) {
    try {
      const res = await linkLead(lead);
      if (res && res.taskId) linked += 1;
    } catch (err) {
      console.warn(`[ads sync] linking Meta lead ${lead._id} failed:`, err.message);
    }
  }
  return linked;
}

/**
 * The lead forms to sync: every form discovered on META_PAGE_ID, plus any listed
 * in META_LEAD_FORM_IDS. Returns [{ id, name }] (name null when not discovered).
 */
async function resolveForms() {
  const byId = new Map();

  const pageId = (process.env.META_PAGE_ID || '').trim();
  if (pageId) {
    try {
      for (const f of await meta.getLeadForms(pageId)) byId.set(String(f.id), orNull(f.name));
    } catch (err) {
      // The explicit list below still syncs — discovery failing must not cost it.
      console.warn(`[ads sync] lead form discovery on page ${pageId} failed:`, err.message);
    }
  }

  const explicit = (process.env.META_LEAD_FORM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const id of explicit) if (!byId.has(id)) byId.set(id, null);

  return [...byId].map(([id, name]) => ({ id, name }));
}

/**
 * Sync every configured lead form, then fill campaigns on contacts. Returns the
 * total lead count across forms. One bad form (deleted, or missing
 * leads_retrieval permission) is logged and skipped so the rest still land;
 * having no form to read, or every form failing, throws.
 *
 * @param {{sinceMs?: number}} [options] only leads submitted after this time —
 *        the frequent lead poll. Default: everything Meta still serves (90 days).
 */
async function syncAllLeads({ sinceMs } = {}) {
  const forms = await resolveForms();
  if (!forms.length) {
    throw new Error('No Meta lead forms to sync: set META_PAGE_ID or META_LEAD_FORM_IDS, and check the token can read the Page');
  }

  let total = 0;
  const newIds = [];
  const failures = [];
  for (const form of forms) {
    try {
      total += await syncLeads(form.id, form.name, newIds, sinceMs);
    } catch (err) {
      console.warn(`[ads sync] lead form ${form.id} failed:`, err.message);
      failures.push(err.message);
    }
  }
  if (failures.length === forms.length) {
    throw new Error(`Every Meta lead form failed to sync (${forms.length}): ${failures[0]}`);
  }

  try {
    const linked = await linkNewLeads(newIds);
    if (newIds.length) console.log(`[ads sync] ${newIds.length} new Meta lead(s), ${linked} linked to a follow-up`);
  } catch (err) {
    // The leads are stored; an unlinked one still shows on the lead page.
    console.warn('[ads sync] linking new Meta leads failed:', err.message);
  }

  try {
    const filled = await fillContactCampaigns({ sinceMs });
    if (filled) console.log(`[ads sync] filled the Meta campaign on ${filled} contact(s)`);
  } catch (err) {
    // The leads are in; a failed fill is retried on the next sync.
    console.warn('[ads sync] contact campaign fill failed:', err.message);
  }

  return total;
}

module.exports = { syncLeads, syncAllLeads, resolveForms, linkNewLeads, upsertedIdsOf };
