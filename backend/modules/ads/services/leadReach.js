// Where Meta's lead count goes: how many of the leads Meta reports turned into
// real people in Bigin.
//
// WHY THIS EXISTS
// ---------------
// The Marketing tab's "Leads" figure is Meta's `lead` result. That is the sum of
// two very different things:
//
//   onsite_conversion.lead_grouped    — Instant Form submissions inside FB/IG.
//                                       One row per submission; we hold each one
//                                       in MetaLead, with a phone number.
//   offsite_conversion.fb_pixel_lead  — times the website pixel fired its Lead
//                                       event. An EVENT count, not a person
//                                       count: a refresh, a double submit or a
//                                       pixel on the thank-you page each add one.
//
// For Nov 2026 that was 482 + 877 = 1,359 against 948 new Bigin contacts, and
// the 877 is where most of the gap lives. So this splits Meta's figure into its
// two halves, then counts the PEOPLE behind them — unique phone numbers from the
// Instant Form leads and the Meta-sourced landing-page leads — and how many of
// those people are Bigin contacts.
//
// Phone is the join key (last 10 digits), the same one the rest of the module
// uses. A person counted once whatever number of forms they submitted.

const MetaLead = require('../models/MetaLead');
const WebLead = require('../models/WebLead');
const Contact = require('../../leads/models/Contact');
const { istDayStart, istDayKey } = require('../../../utils/dates');
const { nextDay, money } = require('./adMetrics');
const googleAds = require('./googleAds');

// The two halves of Meta's `lead` result. `lead` itself is counted by
// cplCache.leadsFromActions; these only explain it.
const FORM_ACTION = 'onsite_conversion.lead_grouped';
const PIXEL_ACTION = 'offsite_conversion.fb_pixel_lead';

// utm_source values our Meta ads put on landing-page links. A WebLead that the
// resolver tied to a Meta campaign counts too, whatever its utm_source says.
const META_UTM_SOURCES = new Set(['meta', 'facebook', 'fb', 'ig', 'instagram']);

/** Sum one action type across insight rows (either the normalised or raw shape). */
function sumAction(rows, wanted) {
  let total = 0;
  for (const row of rows) {
    for (const a of row.actions || []) {
      if (!a || (a.type != null ? a.type : a.action_type) !== wanted) continue;
      const v = Number(a.value);
      if (Number.isFinite(v)) total += v;
    }
  }
  return total;
}

function isMetaWebLead(w) {
  if (w.resolvedCampaignId) return true;
  return META_UTM_SOURCES.has(String(w.utmSource || '').trim().toLowerCase());
}

// A landing-page lead from a Google Ads click: utm_source google / google_SL…,
// or Google's own click id on the landing URL (auto-tagging adds it even when
// the UTM is missing). Meta wins a tie — a lead tagged both ways is Meta's.
const GOOGLE_CLICK_ID = /[?&](gclid|gbraid|wbraid)=/i;
function isGoogleWebLead(w) {
  if (isMetaWebLead(w)) return false;
  if (/^google/i.test(String(w.utmSource || '').trim())) return true;
  return GOOGLE_CLICK_ID.test(String(w.landingUrl || ''));
}

/**
 * The pure part: everything is already loaded, this only counts.
 *
 * @param {object}   p
 * @param {object[]} p.rows       campaign-level insight rows in range
 * @param {number}   p.spend      total spend for those rows (rupees)
 * @param {number}   p.metaLeads  Meta's `lead` total for those rows
 * @param {object[]} p.formLeads  MetaLead docs created in range ({ phoneKey })
 * @param {object[]} p.webLeads   WebLead docs created in range
 * @param {object[]} p.contacts   Bigin contacts whose phoneKeys hit any of the above
 * @param {Date}     p.fromInstant start of the range — a contact older than this
 *                                 was already in Bigin before the ad lead came in
 */
function computeLeadReach({
  rows,
  spend,
  metaLeads,
  formLeads,
  webLeads,
  contacts,
  rangeContacts = [],
  fromInstant,
  googleSpendConnected = false,
}) {
  const formPhones = new Set(formLeads.map((l) => l.phoneKey).filter(Boolean));
  const webPhones = new Set();
  for (const w of webLeads) {
    if (w.phoneKey && isMetaWebLead(w) && !formPhones.has(w.phoneKey)) webPhones.add(w.phoneKey);
  }
  const people = new Set([...formPhones, ...webPhones]);

  // Google Ads people: Google landing-page leads whose phone isn't already a
  // Meta person (one person is credited to one ad platform, Meta first).
  const googlePeople = new Set();
  for (const w of webLeads) {
    if (w.phoneKey && isGoogleWebLead(w) && !people.has(w.phoneKey)) googlePeople.add(w.phoneKey);
  }
  const googleInBigin = new Set();
  for (const c of contacts) {
    for (const k of c.phoneKeys || []) if (googlePeople.has(k)) googleInBigin.add(k);
  }

  // phone -> earliest createdTime of any contact carrying it
  const firstSeen = new Map();
  for (const c of contacts) {
    const t = c.createdTime ? new Date(c.createdTime).getTime() : Infinity;
    for (const k of c.phoneKeys || []) {
      if (!people.has(k)) continue;
      if (!firstSeen.has(k) || t < firstSeen.get(k)) firstSeen.set(k, t);
    }
  }

  let existing = 0;
  for (const t of firstSeen.values()) if (t < fromInstant.getTime()) existing += 1;
  const inBigin = firstSeen.size;

  // Every Bigin contact created in the range, any source — the number Bigin's
  // own contact filter shows — and how many of them carry a Meta lead's phone.
  let contactsFromMeta = 0;
  let contactsFromGoogle = 0;
  const googleTags = new Map(); // Bigin Lead Source on Google contacts -> count
  const overlapPeople = new Set(); // Meta people with a contact created in the range
  for (const c of rangeContacts) {
    const keys = c.phoneKeys || [];
    const hit = keys.find((k) => people.has(k));
    if (hit) {
      contactsFromMeta += 1;
      overlapPeople.add(hit);
    } else if (keys.some((k) => googlePeople.has(k))) {
      contactsFromGoogle += 1;
      const tag = c.leadSource || '(blank)';
      googleTags.set(tag, (googleTags.get(tag) || 0) + 1);
    }
  }
  const contactsOther = rangeContacts.length - contactsFromMeta - contactsFromGoogle;

  // Why `biginContacts.total` and `bigin.total` differ, person by person.
  // Every Meta person in Bigin is exactly one of: has a contact created in the
  // range (the overlap), only has an older contact, or only has a newer one.
  let onlyBefore = 0;
  let onlyAfter = 0;
  for (const [k, t] of firstSeen) {
    if (overlapPeople.has(k)) continue;
    if (t < fromInstant.getTime()) onlyBefore += 1;
    else onlyAfter += 1;
  }

  return {
    // biginContacts.total = both + duplicateContacts + googleContacts + otherSources
    // bigin.total         = both + alreadyInBigin + createdAfter
    reconcile: {
      both: overlapPeople.size,
      duplicateContacts: contactsFromMeta - overlapPeople.size,
      googleContacts: contactsFromGoogle,
      otherSources: contactsOther,
      alreadyInBigin: onlyBefore,
      createdAfter: onlyAfter,
    },
    biginContacts: {
      total: rangeContacts.length,
      fromMeta: contactsFromMeta,
      fromGoogle: contactsFromGoogle,
      other: contactsOther,
    },
    // Google Ads leads, from landing-page forms. No spend here: that comes from
    // the Google Ads API (services/googleAds), which may not be connected.
    google: {
      people: googlePeople.size,
      inBigin: googleInBigin.size,
      missing: googlePeople.size - googleInBigin.size,
      // How Bigin labels them (Lead Source), most common first. Google leads
      // land on the F2F page, so Bigin usually tags them "F2F Class Mylapore".
      biginTags: [...googleTags].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([source, count]) => ({ source, count })),
      spendConnected: googleSpendConnected,
    },
    reported: {
      total: metaLeads,
      form: sumAction(rows, FORM_ACTION),
      website: sumAction(rows, PIXEL_ACTION),
    },
    people: {
      total: people.size,
      form: formPhones.size,
      website: webPhones.size,
    },
    bigin: {
      total: inBigin,
      new: inBigin - existing,
      existing,
      missing: people.size - inBigin,
    },
    // What a lead costs when "lead" means a person who reached Bigin.
    cplBigin: inBigin > 0 ? money(spend / inBigin) : null,
  };
}

/** MetaLead.createdTime is Meta's string ('2026-11-03T07:12:55+0000'). */
function inWindow(value, from, to) {
  const t = new Date(value).getTime();
  return Number.isFinite(t) && t >= from.getTime() && t < to.getTime();
}

/**
 * Load and count for an IST calendar range.
 *
 * @param {{from: string, to: string}} range  'YYYY-MM-DD', inclusive
 * @param {{rows: object[], spend: number, leads: number}} insight  the summary's own roll-up
 */
async function getLeadReach(range, insight) {
  const fromInstant = istDayStart(range.from);
  const toInstant = istDayStart(nextDay(range.to));

  // createdTime is a string, so bound it loosely by day and filter exactly in JS.
  // A day either side covers the IST/UTC offset.
  const loose = { $gte: prevDay(range.from), $lt: nextDay(nextDay(range.to)) };
  const [rawForm, webLeads] = await Promise.all([
    MetaLead.find({ createdTime: loose }, { phoneKey: 1, createdTime: 1 }).lean(),
    WebLead.find(
      { createdAt: { $gte: fromInstant, $lt: toInstant } },
      { phoneKey: 1, utmSource: 1, resolvedCampaignId: 1, landingUrl: 1 }
    ).lean(),
  ]);
  const formLeads = rawForm.filter((l) => inWindow(l.createdTime, fromInstant, toInstant));

  const phones = new Set();
  for (const l of formLeads) if (l.phoneKey) phones.add(l.phoneKey);
  for (const w of webLeads) {
    if (w.phoneKey && (isMetaWebLead(w) || isGoogleWebLead(w))) phones.add(w.phoneKey);
  }

  const [contacts, rangeContacts] = await Promise.all([
    phones.size
      ? Contact.find({ phoneKeys: { $in: [...phones] } }, { phoneKeys: 1, createdTime: 1 }).lean()
      : [],
    Contact.find({ createdTime: { $gte: fromInstant, $lt: toInstant } }, { phoneKeys: 1, leadSource: 1 }).lean(),
  ]);

  return computeLeadReach({
    rows: insight.rows,
    spend: insight.spend,
    metaLeads: insight.leads,
    formLeads,
    webLeads,
    contacts,
    rangeContacts,
    fromInstant,
    googleSpendConnected: googleAds.missingConfig().length === 0,
  });
}

/** The day before a 'YYYY-MM-DD'. */
function prevDay(ymd) {
  const d = new Date(`${ymd}T00:00:00+05:30`);
  return istDayKey(new Date(d.getTime() - 24 * 3600 * 1000));
}

module.exports = { computeLeadReach, getLeadReach, isMetaWebLead, isGoogleWebLead, FORM_ACTION, PIXEL_ACTION };
