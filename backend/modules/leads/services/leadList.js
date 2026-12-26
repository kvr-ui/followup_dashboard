// Every lead the dashboard knows about, one row per person.
//
// A "lead" is anyone with a follow-up Task, a web or Meta form fill, a Deal, or
// a Bigin contact (the MQL list — a contact created in Bigin shows up here as
// soon as the contact webhook stores it) —
// grouped on the shared join key, the last 10 digits of the phone. Calls alone do
// not make a lead (random inbound numbers would flood the list); they are read
// only to decide who OWNS a lead.
//
// Name, phone, owner and state come from leadProfile.buildHeader, the very
// function the lead page header uses, so a row and the profile it opens can never
// disagree about who someone is or where they stand.
//
// SCOPE
// -----
// Admins see every row. A rep sees the rows they own a Task, Deal or Call on,
// plus every row NOBODY owns yet (`unassigned`) — a fresh form fill is fair game
// for whoever picks it up. buildLeadProfile applies the same rule on click.
//
// The whole set is grouped in memory (a few thousand leads) and cached — see
// getCachedLeads. If the collections outgrow that, step 1 becomes a $unionWith
// aggregation.

const WebLead = require('../../ads/models/WebLead');
const MetaLead = require('../../ads/models/MetaLead');
const MetaCampaign = require('../../ads/models/MetaCampaign');
const Deal = require('../../calls/models/Deal');
const Call = require('../../calls/models/Call');
const Contact = require('../models/Contact');
const PitchReview = require('../../deals/models/PitchReview');
const { taskOwnerEmails, isAdmin: userIsAdmin } = require('../../../utils/owner');
const { istDayStart } = require('../../../utils/dates');
const { createSwrCache } = require('../../../utils/swrCache');
const { getCachedTasks } = require('../../../controllers/taskController');
const {
  buildHeader,
  mergeForms,
  biginCampaignOf,
  bodiesOf,
  toDate,
  lower,
  taskAt,
  dealAt,
} = require('./leadProfile');
const { FUNNEL_STAGES, SQL_MIN_CALL_SEC, funnelStage } = require('../../ads/services/leadState');
const { pitchDay } = require('../../deals/services/pitchDay');

const HAS_KEY = { $nin: [null, ''] };
const STATES = ['won', 'lost', 'pipeline', 'followup', 'none'];
const SORTS = ['lastActivity', 'created', 'nextFollowUp', 'name'];
// The AI pitch review's two verdicts (deals/pitchReview/playbook.js), filterable here.
const PITCH_RESULTS = ['complete', 'partial', 'incomplete', 'unverified'];
const { LEAD_TEMPERATURE: TEMPERATURES } = require('../../deals/pitchReview/playbook');
// A pitched lead with no verdict yet, by where its deal stands:
//   __pending  a pitched deal is still open: the AI review is on the way
//   __won      every pitched deal is closed and one was won (closed deals are not auto-reviewed)
//   __lost     every pitched deal was lost
//   __unclear  reviewed, but the calls gave too little to set this verdict
//   __none     any of the above (kept so older links keep working)
const UNREVIEWED = { open: '__pending', won: '__won', lost: '__lost' };
const UNREVIEWED_KEYS = ['__pending', '__won', '__lost', '__unclear'];
const unreviewedKey = (r) => {
  if (!r.pitched) return null;
  if (r.pitchReview) return '__unclear';
  return UNREVIEWED[r.pitchedDealState] || '__pending';
};
// The same buckets for the lead temperature, which only an OPEN deal has: a lead whose
// pitched deals are all closed is under __won / __lost whether or not it was reviewed.
const noTemperatureKey = (r) => {
  if (!r.pitched) return null;
  if (r.pitchedDealState === 'won' || r.pitchedDealState === 'lost') return UNREVIEWED[r.pitchedDealState];
  return r.pitchReview && r.pitchReview.dealOpen ? '__unclear' : '__pending';
};
const MAX_LIMIT = 200;

const SOURCE_LABELS = { web: 'Web form', meta: 'Meta form' };

// Same rule as the Funnel: Bigin's own duration when the call is logged in
// Bigin, else TeleCMI's.
const callSeconds = (c) => Number(c.biginDurationSec != null ? c.biginDurationSec : c.duration) || 0;

function fail(status, message) {
  return { status, body: { success: false, message } };
}

function earliest(dates) {
  const ok = dates.map(toDate).filter(Boolean);
  return ok.length ? new Date(Math.min(...ok.map((d) => d.getTime()))) : null;
}

function latest(dates) {
  const ok = dates.map(toDate).filter(Boolean);
  return ok.length ? new Date(Math.max(...ok.map((d) => d.getTime()))) : null;
}

const newestFirst = (atOf) => (a, b) =>
  (toDate(atOf(b)) || 0) - (toDate(atOf(a)) || 0);

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function loadSources() {
  const [tasks, webLeads, metaLeads, deals, calls, campaigns, contacts, reviews] = await Promise.all([
    // The follow-ups list's own warm cache (slim rows: body, receivedAt,
    // leadSource, phoneKey). A fresh Task read costs ~25s on Atlas M0.
    getCachedTasks().then((rows) => rows.filter((t) => t.phoneKey)),
    WebLead.find(
      { phoneKey: HAS_KEY },
      {
        phoneKey: 1,
        name: 1,
        firstName: 1,
        lastName: 1,
        phone: 1,
        source: 1,
        utmCampaign: 1,
        resolvedCampaignId: 1,
        createdAt: 1,
      }
    ).lean(),
    MetaLead.find(
      { phoneKey: HAS_KEY },
      { phoneKey: 1, fieldData: 1, campaignId: 1, formId: 1, createdTime: 1, syncedAt: 1 }
    ).lean(),
    Deal.find(
      { contactPhoneKey: HAS_KEY },
      {
        zohoId: 1, // joins the deal to its AI pitch review
        contactPhoneKey: 1,
        contactName: 1,
        contactPhone: 1,
        ownerName: 1,
        ownerEmail: 1,
        outcome: 1,
        stage: 1,
        leadSource: 1,
        leadSourceKey: 1,
        // The pitch (Bigin's Pitched / Pitched Date / Course Category) — rolled
        // up per lead for the Pitched, Pitched-date and Course filters.
        pitched: 1,
        pitchedDate: 1,
        createdTime: 1, // a pitch with no Pitched Date counts on this day
        courseCategory: 1,
        modifiedTime: 1,
        createdAt: 1,
        updatedAt: 1,
      }
    ).lean(),
    // Ownership, and the funnel stage: an owned call claims a lead, a call over
    // SQL_MIN_CALL_SEC qualifies one. Any other call changes nothing.
    Call.find(
      {
        $or: [
          { ownerEmail: HAS_KEY },
          { duration: { $gt: SQL_MIN_CALL_SEC } },
          { biginDurationSec: { $gt: SQL_MIN_CALL_SEC } },
        ],
      },
      { phoneKeys: 1, ownerEmail: 1, duration: 1, biginDurationSec: 1 }
    ).lean(),
    MetaCampaign.find({}, { name: 1 }).lean(),
    Contact.find(
      { 'phoneKeys.0': { $exists: true } },
      { phoneKeys: 1, name: 1, phone: 1, mobile: 1, leadSource: 1, campaignName: 1, ownerName: 1, ownerEmail: 1, createdTime: 1, modifiedTime: 1 }
    ).lean(),
    // The AI pitch review per deal — only finished ones carry a verdict.
    PitchReview.find(
      { status: { $in: ['ready', 'insufficient_evidence'] } },
      { dealZohoId: 1, pitchCompletion: 1, leadTemperature: 1, scriptAdherence: 1, reviewedAt: 1 }
    ).lean(),
  ]);
  return { tasks, webLeads, metaLeads, deals, calls, campaigns, contacts, reviews };
}

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

/** The earliest open task's due date (YYYY-MM-DD as Bigin sends it), or null. */
function nextFollowUp(tasks) {
  const due = [];
  for (const task of tasks) {
    for (const b of bodiesOf(task)) {
      if (lower(b.Status) === 'completed' || !b.Due_Date) continue;
      due.push(String(b.Due_Date));
    }
  }
  return due.sort()[0] || null;
}

function campaignOf(form, campaignNames) {
  if (!form) return null;
  if (form.kind === 'web') {
    const { resolvedCampaignId, utmCampaign } = form.lead;
    return (resolvedCampaignId && campaignNames.get(resolvedCampaignId)) || utmCampaign || null;
  }
  const id = form.lead.campaignId;
  return id ? campaignNames.get(id) || id : null;
}

/**
 * A lead's pitch, rolled up from its deals (a lead can have several):
 *   pitched      any deal is ticked Pitched
 *   pitchedDate  the most recent pitch day among pitched deals (YYYY-MM-DD) —
 *                Bigin's Pitched Date, or the deal's created day when the rep
 *                left it blank (deals/services/pitchDay, shared with the
 *                Pitches page)
 *   pitchedDateAssumed  true when that latest day is such a created-day stand-in
 *   courses      every Course Category on any of its deals, de-duplicated
 *   pitchedDealState  where the lead's pitched deals stand, for "not reviewed"
 *                buckets: 'open' when any pitched deal is still open (its AI
 *                review is on the way), else 'won' when any was won, else
 *                'lost'; null when nothing is pitched
 */
function pitchOf(deals) {
  const pitchedDeals = deals.filter((d) => d.pitched === true);
  let latest = null;
  for (const d of pitchedDeals) {
    const p = pitchDay(d);
    // On a tie the real Pitched Date wins over a stand-in.
    if (p.day && (!latest || p.day > latest.day || (p.day === latest.day && latest.assumed && !p.assumed))) latest = p;
  }
  return {
    pitched: pitchedDeals.length > 0,
    pitchedDate: latest ? latest.day : null,
    pitchedDateAssumed: latest ? latest.assumed : false,
    pitchedDealState: !pitchedDeals.length
      ? null
      : pitchedDeals.some((d) => d.outcome !== 'won' && d.outcome !== 'lost')
        ? 'open'
        : pitchedDeals.some((d) => d.outcome === 'won')
          ? 'won'
          : 'lost',
    courses: [...new Set(deals.map((d) => d.courseCategory).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * The lead's AI pitch review, from its deals' reviews. A lead can have several deals:
 * an OPEN deal's review wins (it is the pitch still in play), then the newest.
 *   { result, temperature, score, dealOpen } or null when no deal of the lead has been
 *   reviewed. `temperature` is null when that deal is closed: it was sold or it was not.
 */
function pitchReviewOf(deals, reviewsByDeal) {
  let best = null;
  for (const d of deals) {
    const r = d.zohoId && reviewsByDeal.get(String(d.zohoId));
    if (!r) continue;
    const open = d.outcome !== 'won' && d.outcome !== 'lost';
    const at = r.reviewedAt ? new Date(r.reviewedAt).getTime() : 0;
    if (!best || (open && !best.open) || (open === best.open && at > best.at)) best = { r, open, at };
  }
  if (!best) return null;
  return {
    result: best.r.pitchCompletion || null,
    temperature: best.open && TEMPERATURES.includes(best.r.leadTemperature) ? best.r.leadTemperature : null,
    score: best.r.scriptAdherence ?? null,
    dealOpen: best.open,
  };
}

/** Does a lead's verdict (or, with none, its bucket `key`) match the filter value? */
function verdictMatches(r, verdict, want, key) {
  if (want === '__none') return Boolean(r.pitched && !verdict);
  if (UNREVIEWED_KEYS.includes(want)) return !verdict && key === want;
  return verdict === want;
}

function buildRow(phoneKey, group, campaignNames, reviewsByDeal = new Map()) {
  const tasks = group.tasks.sort(newestFirst(taskAt));
  const deals = group.deals.sort(newestFirst(dealAt));
  const forms = mergeForms(group.webLeads, group.metaLeads);
  const contacts = group.contacts.sort(newestFirst((c) => c.createdTime));
  const header = buildHeader({ phoneKey, tasks, forms, deals, calls: [], contacts });

  const owners = new Set(group.callOwners);
  contacts.forEach((c) => lower(c.ownerEmail) && owners.add(lower(c.ownerEmail)));
  tasks.forEach((t) => taskOwnerEmails(t).forEach((e) => owners.add(lower(e))));
  deals.forEach((d) => lower(d.ownerEmail) && owners.add(lower(d.ownerEmail)));

  // A cached Task row carries Bigin's own Created_Time / Modified_Time on each
  // task body, and receivedAt (the last webhook) on the document.
  const taskBodies = tasks.flatMap(bodiesOf);
  const createdAt = earliest([
    ...taskBodies.map((b) => b.Created_Time),
    ...tasks.map((t) => t.receivedAt),
    ...forms.map((f) => f.at),
    ...deals.map((d) => d.createdAt),
    ...contacts.map((c) => c.createdTime),
  ]);
  const lastActivity = latest([
    ...tasks.map((t) => t.receivedAt),
    ...taskBodies.map((b) => b.Modified_Time),
    ...forms.map((f) => f.at),
    ...deals.map(dealAt),
    ...contacts.map((c) => c.modifiedTime),
  ]);

  return {
    phoneKey,
    name: header.name,
    phone: header.phone,
    state: header.state,
    stage: funnelStage({ deals, hasQualifyingCall: group.qualified }),
    ownerName: header.ownerName,
    ownerEmail: header.ownerEmail,
    source: SOURCE_LABELS[header.leadSource] || header.leadSource || null,
    campaign: campaignOf(forms[0], campaignNames) || biginCampaignOf(contacts),
    nextFollowUp: nextFollowUp(tasks),
    ...pitchOf(deals),
    pitchReview: pitchReviewOf(deals, reviewsByDeal),
    createdAt,
    lastActivity,
    unassigned: owners.size === 0,
    counts: {
      tasks: tasks.length,
      forms: forms.length,
      deals: deals.length,
    },
    // Internal: scoping only, stripped before the response.
    _owners: owners,
  };
}

/** Every lead, grouped by phoneKey. Exported for the tests. */
function groupLeads({ tasks, webLeads, metaLeads, deals, calls, campaigns, contacts = [], reviews = [] }) {
  const groups = new Map();
  const group = (key) => {
    if (!groups.has(key)) {
      groups.set(key, {
        tasks: [],
        webLeads: [],
        metaLeads: [],
        deals: [],
        contacts: [],
        callOwners: new Set(),
        qualified: false,
      });
    }
    return groups.get(key);
  };

  tasks.forEach((t) => group(t.phoneKey).tasks.push(t));
  webLeads.forEach((w) => group(w.phoneKey).webLeads.push(w));
  metaLeads.forEach((m) => group(m.phoneKey).metaLeads.push(m));
  deals.forEach((d) => group(d.contactPhoneKey).deals.push(d));
  contacts.forEach((c) => (c.phoneKeys || []).forEach((k) => group(k).contacts.push(c)));

  // After the lead-making sources: a call never creates a row, only claims or
  // qualifies one.
  for (const call of calls) {
    const owner = lower(call.ownerEmail);
    const qualifies = callSeconds(call) > SQL_MIN_CALL_SEC;
    for (const key of call.phoneKeys || []) {
      const g = groups.get(key);
      if (!g) continue;
      if (owner) g.callOwners.add(owner);
      if (qualifies) g.qualified = true;
    }
  }

  const campaignNames = new Map(campaigns.map((c) => [String(c._id), c.name]));
  const reviewsByDeal = new Map(reviews.map((r) => [String(r.dealZohoId), r]));
  return [...groups.entries()].map(([key, g]) => buildRow(key, g, campaignNames, reviewsByDeal));
}

// ---------------------------------------------------------------------------
// Scope, filter, sort, page
// ---------------------------------------------------------------------------

function inScope(row, user) {
  if (userIsAdmin(user)) return true;
  const mine = lower(user && user.ownerEmail);
  return row.unassigned || (Boolean(mine) && row._owners.has(mine));
}

/** A YYYY-MM-DD bound as an IST day edge — the team works in IST. */
function dayEdge(value, endOfDay) {
  const d = istDayStart(value);
  if (!d) return null;
  return endOfDay ? new Date(d.getTime() + 86400000) : d;
}

function compare(sort) {
  const time = (d) => (d ? new Date(d).getTime() : null);
  // Nulls always sink, whichever way the column runs.
  const nullsLast = (a, b, cmp) => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : cmp(a, b));
  switch (sort) {
    case 'created':
      return (a, b) => nullsLast(time(a.createdAt), time(b.createdAt), (x, y) => y - x);
    case 'nextFollowUp':
      return (a, b) => nullsLast(a.nextFollowUp, b.nextFollowUp, (x, y) => x.localeCompare(y));
    case 'name':
      return (a, b) => nullsLast(a.name, b.name, (x, y) => x.localeCompare(y));
    default:
      return (a, b) => nullsLast(time(a.lastActivity), time(b.lastActivity), (x, y) => y - x);
  }
}

/** The Owner dropdown: admins only — a rep's scope is pinned server-side. */
function ownerFacet(owners, isAdmin) {
  return isAdmin
    ? [...owners.entries()]
        .map(([email, name]) => ({ email, name }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
}

/**
 * Pure: scoped + filtered + sorted + paged rows, plus the facets the filter bar
 * needs. Exported so the tests can drive it without a database.
 */
function selectRows(allRows, query, user) {
  const isAdmin = userIsAdmin(user);
  const q = String(query.q || '').trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const status = STATES.includes(query.status) ? query.status : '';
  const stage = FUNNEL_STAGES.includes(query.stage) ? query.stage : '';
  const source = String(query.source || '');
  const owner = isAdmin ? lower(query.owner) : '';
  const unassigned = query.unassigned === '1' || query.unassigned === 'true';
  const from = dayEdge(query.from, false);
  const to = dayEdge(query.to, true);
  const pitched = query.pitched === 'yes' || query.pitched === 'no' ? query.pitched : '';
  // Pitch dates are calendar strings (YYYY-MM-DD, IST as Bigin stores them),
  // so the range is a plain string compare — no timezone shifting.
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  const pitchedFrom = day(query.pitchedFrom);
  const pitchedTo = day(query.pitchedTo);
  const course = String(query.course || ''); // a course, or '__none'
  // AI pitch review: a verdict, or an unreviewed bucket (UNREVIEWED_KEYS, or '__none' for all of them).
  const pick = (v, allowed) => (allowed.includes(v) || v === '__none' || UNREVIEWED_KEYS.includes(v) ? v : '');
  const pitchResult = pick(query.pitchResult, PITCH_RESULTS);
  const temperature = pick(query.temperature, TEMPERATURES);
  const sort = SORTS.includes(query.sort) ? query.sort : 'lastActivity';
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), MAX_LIMIT);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);

  const scoped = allRows.filter((r) => inScope(r, user));

  // Facets come from the scoped set, before the filters, so a dropdown never
  // offers only the value that is already selected.
  const owners = new Map();
  const sources = new Set();
  const byState = Object.fromEntries(STATES.map((s) => [s, 0]));
  const byStage = Object.fromEntries(FUNNEL_STAGES.map((s) => [s, 0]));
  const byPitched = { yes: 0, no: 0 };
  const courses = new Map(); // course -> leads
  let noCourse = 0;
  const byPitchResult = Object.fromEntries([...PITCH_RESULTS, ...UNREVIEWED_KEYS, '__none'].map((k) => [k, 0]));
  const byTemperature = Object.fromEntries([...TEMPERATURES, ...UNREVIEWED_KEYS, '__none'].map((k) => [k, 0]));
  let unassignedCount = 0;
  for (const r of scoped) {
    if (r.ownerEmail) owners.set(lower(r.ownerEmail), r.ownerName || r.ownerEmail);
    if (r.source) sources.add(r.source);
    byState[r.state] = (byState[r.state] || 0) + 1;
    byStage[r.stage] = (byStage[r.stage] || 0) + 1;
    byPitched[r.pitched ? 'yes' : 'no'] += 1;
    for (const c of r.courses || []) courses.set(c, (courses.get(c) || 0) + 1);
    if (!r.courses || !r.courses.length) noCourse += 1;
    // Only pitched leads are counted under "not reviewed": an unpitched lead was never due one.
    const pr = r.pitchReview;
    const waiting = unreviewedKey(r);
    if (pr && pr.result) byPitchResult[pr.result] += 1;
    else if (waiting) (byPitchResult[waiting] += 1), (byPitchResult.__none += 1);
    if (pr && pr.temperature) byTemperature[pr.temperature] += 1;
    else if (r.pitched) (byTemperature[noTemperatureKey(r)] += 1), (byTemperature.__none += 1);
    if (r.unassigned) unassignedCount += 1;
  }

  const filtered = scoped.filter((r) => {
    if (status && r.state !== status) return false;
    if (stage && r.stage !== stage) return false;
    if (source && r.source !== source) return false;
    if (owner && !r._owners.has(owner)) return false;
    if (unassigned && !r.unassigned) return false;
    if (pitched === 'yes' && !r.pitched) return false;
    if (pitched === 'no' && r.pitched) return false;
    // A pitched-date range only ever matches leads that HAVE a pitch date.
    if (pitchedFrom && !(r.pitchedDate && r.pitchedDate >= pitchedFrom)) return false;
    if (pitchedTo && !(r.pitchedDate && r.pitchedDate <= pitchedTo)) return false;
    if (course === '__none' && r.courses && r.courses.length) return false;
    if (course && course !== '__none' && !(r.courses || []).includes(course)) return false;
    if (pitchResult && !verdictMatches(r, r.pitchReview && r.pitchReview.result, pitchResult, unreviewedKey(r))) return false;
    if (temperature && !verdictMatches(r, r.pitchReview && r.pitchReview.temperature, temperature, noTemperatureKey(r))) return false;
    if (from || to) {
      const at = r.createdAt ? new Date(r.createdAt).getTime() : null;
      if (at == null) return false;
      if (from && at < from.getTime()) return false;
      if (to && at >= to.getTime()) return false;
    }
    if (q) {
      const nameHit = lower(r.name).includes(q);
      const phoneHit = qDigits.length >= 3 && String(r.phone || r.phoneKey).replace(/\D/g, '').includes(qDigits);
      if (!nameHit && !phoneHit) return false;
    }
    return true;
  });

  filtered.sort(compare(sort));
  const rows = filtered
    .slice((page - 1) * limit, page * limit)
    // eslint-disable-next-line no-unused-vars
    .map(({ _owners, ...row }) => row);

  return {
    rows,
    total: filtered.length,
    page,
    limit,
    facets: {
      total: scoped.length,
      byState,
      byStage,
      unassigned: unassignedCount,
      byPitched,
      courses: [...courses].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count })),
      noCourse,
      byPitchResult,
      byTemperature,
      sources: [...sources].sort(),
      owners: ownerFacet(owners, isAdmin),
    },
  };
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------
// Deals and Calls still take seconds on Atlas M0, so the grouped rows are kept
// in memory and refreshed in the background (stale-while-revalidate), the same
// way the follow-ups list is. A rep's status change shows up within one TTL.

const LIST_CACHE_TTL_MS = Number(process.env.LEAD_LIST_CACHE_TTL_MS || 60000);
const listCache = createSwrCache({
  name: 'leadList',
  ttlMs: LIST_CACHE_TTL_MS,
  load: async () => groupLeads(await loadSources()),
});

const getCachedLeads = () => listCache.get();

/** Drop the cache so the next read reloads — the contact webhook calls this. */
const invalidateLeadListCache = () => listCache.invalidate();

/** Warm at boot, after the task cache, so the first Leads tab isn't the slow one. */
async function warmLeadListCache() {
  const rows = await getCachedLeads();
  console.log(`Lead list cache warmed: ${rows.length} leads`);
}

/**
 * @param {object} query req.query
 * @param {object} user the authenticated user (role, ownerEmail)
 * @returns {Promise<{status: number, body: object}>}
 */
async function buildLeadList(query, user) {
  let rows;
  try {
    rows = await getCachedLeads();
  } catch (err) {
    console.error('[lead-list] load failed:', err && err.message ? err.message : err);
    return fail(503, 'Could not load leads right now — please try again');
  }
  return {
    status: 200,
    body: { success: true, ...selectRows(rows, query || {}, user) },
  };
}

module.exports = { buildLeadList, warmLeadListCache, invalidateLeadListCache, reloadLeadListCache: listCache.reload, groupLeads, selectRows };
