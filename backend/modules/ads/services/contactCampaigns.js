// Fill the Meta campaign / ad set on Bigin contacts from the Meta leads we sync.
//
// LeadChain used to stamp the campaign id (Mailing_Country) and ad set id
// (Description) on every contact it created. It stopped on 2026-11-22, which
// left every newer contact unattributed in the funnel and ad-performance views.
// The Meta lead itself still knows its campaign, so it is read from there.
//
// Which lead belongs to which contact, strongest first:
//   1. Contact.metaLeadId — LeadChain's own `Social_Lead_ID` on the Bigin record,
//      which IS the Meta lead id. Exact.
//   2. Same phone, submitted close to when the contact was created. LeadChain
//      creates the contact within minutes of the submission, so the window is
//      tight: from MAX_BEFORE_MS before the contact to MAX_AFTER_MS after it.
//
// Only contacts with NO campaign are touched — a value LeadChain stamped is never
// overwritten — and only with a campaign the ads sync knows, so the reports can
// name it.

const Contact = require('../../leads/models/Contact');
const MetaLead = require('../models/MetaLead');
const { toDate } = require('../../../utils/dates');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BEFORE_MS = 7 * DAY_MS;
const MAX_AFTER_MS = 1 * DAY_MS;

/**
 * The Meta lead this contact most likely came from, or null.
 * Pure — exported for tests.
 *
 * @param {object} contact {metaLeadId, phoneKeys, createdTime}
 * @param {Map<string, object>} leadsById MetaLead by _id
 * @param {Map<string, object[]>} leadsByPhone MetaLeads by phoneKey
 */
function matchLead(contact, leadsById, leadsByPhone) {
  if (contact.metaLeadId && leadsById.has(String(contact.metaLeadId))) {
    return leadsById.get(String(contact.metaLeadId));
  }

  const created = toDate(contact.createdTime);
  if (!created) return null;
  const at = created.getTime();

  let best = null;
  let bestGap = Infinity;
  for (const key of contact.phoneKeys || []) {
    for (const lead of leadsByPhone.get(key) || []) {
      const t = toDate(lead.createdTime);
      if (!t) continue;
      const diff = t.getTime() - at; // negative: submitted before the contact
      if (diff < -MAX_BEFORE_MS || diff > MAX_AFTER_MS) continue;
      const gap = Math.abs(diff);
      if (gap < bestGap) {
        best = lead;
        bestGap = gap;
      }
    }
  }
  return best;
}

/**
 * Fill metaCampaignId / metaAdsetId on every contact that has no campaign and
 * matches a synced Meta lead. Returns how many contacts were updated.
 *
 * @param {{sinceMs?: number}} [options] only consider leads submitted after this
 *        time, so the frequent lead poll does not re-read every lead we hold.
 */
async function fillContactCampaigns({ sinceMs } = {}) {
  // Only leads with a known campaign can attribute anything.
  const leads = await MetaLead.find(
    {
      campaignId: { $ne: null },
      // createdTime is Meta's UTC ISO string, so it compares as text.
      ...(sinceMs ? { createdTime: { $gte: new Date(sinceMs).toISOString().slice(0, 19) } } : {}),
    },
    { _id: 1, createdTime: 1, campaignId: 1, adsetId: 1, phoneKey: 1 }
  ).lean();
  if (!leads.length) return 0;

  const leadsById = new Map();
  const leadsByPhone = new Map();
  for (const lead of leads) {
    leadsById.set(String(lead._id), lead);
    if (!lead.phoneKey) continue;
    if (!leadsByPhone.has(lead.phoneKey)) leadsByPhone.set(lead.phoneKey, []);
    leadsByPhone.get(lead.phoneKey).push(lead);
  }

  const contacts = await Contact.find(
    {
      metaCampaignId: null,
      $or: [{ metaLeadId: { $in: [...leadsById.keys()] } }, { phoneKeys: { $in: [...leadsByPhone.keys()] } }],
    },
    { _id: 1, metaLeadId: 1, phoneKeys: 1, createdTime: 1 }
  ).lean();

  const ops = [];
  for (const contact of contacts) {
    const lead = matchLead(contact, leadsById, leadsByPhone);
    if (!lead) continue;
    const set = { metaCampaignId: String(lead.campaignId), metaCampaignFrom: 'meta-lead' };
    if (lead.adsetId) set.metaAdsetId = String(lead.adsetId);
    ops.push({
      updateOne: {
        // Re-checked in the filter: a webhook that stamped a campaign meanwhile wins.
        filter: { _id: contact._id, metaCampaignId: null },
        update: { $set: set },
      },
    });
  }

  if (!ops.length) return 0;
  const res = await Contact.bulkWrite(ops, { ordered: false });
  return res.modifiedCount || 0;
}

module.exports = { fillContactCampaigns, matchLead, MAX_BEFORE_MS, MAX_AFTER_MS };
