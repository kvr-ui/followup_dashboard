// Create a deal in Bigin from the dashboard, and edit its pitch afterwards.
//
//   createDeal(user, input)          POST /api/deals
//   updateDealPitch(user, id, input) PATCH /api/deals/:zohoId
//
// Who may do what:
//   - an admin: any lead, any deal
//   - a rep:    only a lead they OWN (a Task, Deal, Call or Bigin contact in
//               their name — the lead profile's own test), and only a deal whose
//               owner they are. Unlike opening a lead, an unassigned lead is NOT
//               open to every rep here: a deal is a claim on the lead.
//
// Bigin is the source of truth. Every write goes there first; only after Bigin
// accepts it is the record read back and mirrored through dealStore.upsertDeal,
// the same path the webhook and poll use, so the local copy never holds a deal
// Bigin doesn't have.
//
// Every function resolves to { status, body } and never throws for a user or
// Bigin error. The route only translates that to HTTP.

const Task = require('../../../models/Task');
const Deal = require('../../calls/models/Deal');
const Call = require('../../calls/models/Call');
const Contact = require('../../leads/models/Contact');
const zoho = require('../../../services/zoho');
const { isAdmin } = require('../../../utils/owner');
const { upsertDeal, fetchDealRecord } = require('../../calls/services/dealStore');
const { repOwnsSomething, biginContactIdOf, PHONE_KEY_RE } = require('../../leads/services/leadProfile');
const { getDealFields, invalidateDealFields } = require('./dealFields');
const ownerResolver = require('./ownerResolver');

const MODULE = 'Deals';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAME = 120;
const MAX_DESCRIPTION = 2000;

const fail = (status, message, extra) => ({ status, body: { success: false, message, ...extra } });
const lower = (v) => (v ? String(v).trim().toLowerCase() : '');

/** A real calendar date in YYYY-MM-DD, or false. */
function isDate(v) {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// ---------------------------------------------------------------------------
// Validation — one place for the rules both create and edit share
// ---------------------------------------------------------------------------

/**
 * The pitch fields from the request, checked against Bigin's own options.
 * Returns { error } or { fields } where fields are already keyed by API name.
 * Only keys present in `input` are validated/emitted, so an edit can send one.
 */
function pitchFields(input, meta, { keepCourse = null } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);

  if (has('pitched')) {
    if (typeof input.pitched !== 'boolean') return { error: 'pitched must be true or false' };
    out[meta.pitched.apiName] = input.pitched;
  }

  if (has('pitchedDate')) {
    const v = blank(input.pitchedDate) ? null : String(input.pitchedDate).trim();
    if (v && !isDate(v)) return { error: 'Pitched date must be a valid date (YYYY-MM-DD)' };
    if (v && v > latestToday()) return { error: 'Pitched date cannot be in the future' };
    out[meta.pitchedDate.apiName] = v === null ? null : asBiginDate(v, meta.pitchedDate.type);
  }

  // A pitch date without a pitch is a contradiction, so unticking clears the
  // date. The "pitched needs a date" rule depends on what the deal already
  // holds, so the callers check it (createDeal / updateDealPitch).
  if (has('pitched') && input.pitched === false) out[meta.pitchedDate.apiName] = null;

  if (has('courseCategory')) {
    const v = blank(input.courseCategory) ? null : String(input.courseCategory);
    // The deal's CURRENT value is always allowed back, even if Bigin has since
    // retired that option — otherwise one removed option would lock every deal
    // that carries it out of any pitch edit.
    if (v && v !== keepCourse && !meta.courseCategory.options.includes(v)) {
      return { error: `"${v}" is not a Course Category in Bigin` };
    }
    out[meta.courseCategory.apiName] = meta.courseCategory.type === 'multiselectpicklist' ? (v ? [v] : []) : v;
  }

  return { fields: out };
}

const blank = (v) => v == null || String(v).trim() === '';

/**
 * The newest date that is "today" anywhere on Earth (UTC+14). A pitch can't be
 * in the future, but the server's clock (UTC) and the rep's (IST) disagree for
 * 5½ hours a day — this never refuses a rep's real today.
 */
function latestToday() {
  return new Date(Date.now() + 14 * 3600 * 1000).toISOString().slice(0, 10);
}

/** A Bigin date field takes YYYY-MM-DD; a datetime field needs a time and offset. */
function asBiginDate(v, type) {
  return type === 'datetime' ? `${v}T00:00:00+05:30` : v;
}

/** Metadata, or a { status, body } failure when Bigin's setup is incomplete. */
async function loadMeta() {
  if (!zoho.isConfigured()) return { failure: fail(503, 'Bigin is not configured on this server') };
  let meta;
  try {
    meta = await getDealFields();
  } catch (err) {
    return { failure: fail(503, `Could not read Bigin's deal fields: ${err.message}`) };
  }
  if (meta.missing.length) {
    return {
      failure: fail(500, `Bigin is missing: ${meta.missing.join(', ')}. Check the Deals module fields in Bigin.`),
    };
  }
  return { meta };
}

/** Read the record back from Bigin and mirror it. A failed read is not a failed write. */
async function mirror(zohoId) {
  try {
    const rec = await fetchDealRecord(zohoId);
    if (!rec) return null;
    const { deal } = await upsertDeal(rec, 'dashboard');
    // The Leads page rolls the pitch up per lead — show the change right away.
    require('../../leads/services/leadList').invalidateLeadListCache();
    return deal;
  } catch (err) {
    console.error(`[deals] mirror ${zohoId} failed:`, err.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Duplicate protection and the audit trail
// ---------------------------------------------------------------------------

// Two ways one click becomes two deals in Bigin:
//   1. a double submit while the first save is still in flight
//   2. a request that timed out in the browser AFTER Bigin created the deal,
//      followed by the rep pressing Save again
// The first is refused while a create for the same contact is running; the
// second by remembering each created deal (contact + name + stage) briefly.
//
// In-memory on purpose: the backend runs as one container (docker-compose). If
// it is ever scaled out, this must move to a shared store.
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const creating = new Set(); // contact ids with a create in flight
const recentCreates = new Map(); // dupKey -> { zohoId, at }

function recentCreate(key) {
  const now = Date.now();
  for (const [k, v] of recentCreates) if (now - v.at > DUPLICATE_WINDOW_MS) recentCreates.delete(k);
  return recentCreates.get(key) || null;
}

/** Who did it, for the log: never a token, only the account's identity. */
const actor = (user) => (user && (user.email || user.ownerEmail || user.username || String(user._id))) || 'unknown';

function audit(event, fields) {
  console.info(`[deals] ${event} ${JSON.stringify(fields)}`);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * The exact Bigin record for a new deal. One function, shared with the setup
 * check script (scripts/checkDealSetup.js), so what the check sends is what
 * the dashboard sends.
 */
function buildDealRecord(meta, { name, stage, contactId, pitchFields = {}, ownerId, closingDate, amount, description }) {
  const record = {
    Deal_Name: name,
    Stage: stage,
    Contact_Name: { id: contactId },
    // A new record has nothing to clear, so empty pitch fields are left out.
    ...Object.fromEntries(
      Object.entries(pitchFields).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length))
    ),
  };
  if (ownerId) record.Owner = { id: ownerId };
  if (closingDate) record.Closing_Date = closingDate;
  if (amount !== null && amount !== undefined) record.Amount = amount;
  if (description) record.Description = description;
  if (meta.pipeline.layout) {
    record.Layout = { id: meta.pipeline.layout.id };
    if (meta.pipeline.hasPipelineField) record.Pipeline = { id: meta.pipeline.layout.id };
    else if (meta.pipeline.pipelineValue) record.Pipeline = meta.pipeline.pipelineValue;
  }
  if (meta.pipeline.subPipeline) record.Sub_Pipeline = meta.pipeline.subPipeline;
  return record;
}

/** Ownership + contact for one lead, from the mirrored collections. */
async function leadFacts(phoneKey) {
  const [tasks, deals, calls, contacts] = await Promise.all([
    Task.find({ phoneKey }, { body: 1 }).sort({ receivedAt: -1 }).lean(),
    Deal.find({ contactPhoneKey: phoneKey }, { ownerEmail: 1, contactId: 1, modifiedTime: 1 })
      .sort({ modifiedTime: -1 })
      .lean(),
    Call.find({ phoneKeys: phoneKey }, { ownerEmail: 1 }).lean(),
    Contact.find({ phoneKeys: phoneKey }, { zohoId: 1, ownerEmail: 1 }).sort({ createdTime: -1 }).lean(),
  ]);
  return { tasks, deals, calls, contacts };
}

/** Who owns the lead, for an admin creating on someone else's lead. */
function leadOwnerEmail({ contacts, deals, tasks }) {
  const c = contacts.find((x) => x.ownerEmail);
  if (c) return c.ownerEmail;
  const d = deals.find((x) => x.ownerEmail);
  if (d) return d.ownerEmail;
  for (const t of tasks) {
    const body = Array.isArray(t.body) ? t.body : [t.body];
    const o = body.find((b) => b && b.Owner && b.Owner.email);
    if (o) return o.Owner.email;
  }
  return null;
}

async function createDeal(user, input = {}) {
  const phoneKey = String(input.phoneKey || '');
  if (!PHONE_KEY_RE.test(phoneKey)) return fail(400, 'phoneKey must be exactly 10 digits');

  if (input.dealName != null && typeof input.dealName !== 'string') return fail(400, 'Deal name must be text');
  const name = String(input.dealName || '').trim();
  if (!name) return fail(400, 'Deal name is required');
  if (name.length > MAX_NAME) return fail(400, `Deal name must be ${MAX_NAME} characters or fewer`);

  if (input.description != null && typeof input.description !== 'string') {
    return fail(400, 'Description must be text');
  }
  const description = input.description == null ? '' : input.description.trim();
  if (description.length > MAX_DESCRIPTION) return fail(400, 'Description is too long');

  let amount = null;
  if (!blank(input.amount)) {
    // Number(true) is 1 and Number([5]) is 5 — only numbers and numeric text count.
    if (typeof input.amount !== 'number' && typeof input.amount !== 'string') {
      return fail(400, 'Amount must be a number');
    }
    amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount < 0) return fail(400, 'Amount must be zero or a positive number');
  }

  const closingDate = blank(input.closingDate) ? null : String(input.closingDate).trim();
  if (closingDate && !isDate(closingDate)) return fail(400, 'Closing date must be a valid date (YYYY-MM-DD)');

  const { meta, failure } = await loadMeta();
  if (failure) return failure;

  const stage = typeof input.stage === 'string' ? input.stage : '';
  if (!stage) return fail(400, 'Stage is required');
  if (!meta.stages.includes(stage)) return fail(400, `"${stage}" is not a stage in ${meta.pipeline.name}`);

  if (input.pitched != null && typeof input.pitched !== 'boolean') return fail(400, 'pitched must be true or false');
  const pitched = input.pitched === true;
  if (pitched && blank(input.pitchedDate)) return fail(400, 'Pitched date is required when the deal is marked as pitched');
  const pitch = pitchFields(
    // Not pitched: the date is dropped (pitchFields clears it), never rejected.
    { pitched, pitchedDate: pitched ? input.pitchedDate : null, courseCategory: input.courseCategory },
    meta
  );
  if (pitch.error) return fail(400, pitch.error);

  // ---- access ---------------------------------------------------------------
  const facts = await leadFacts(phoneKey);
  const admin = isAdmin(user);
  if (!admin && !repOwnsSomething(user, facts)) return fail(403, 'You can only add deals to your own leads');

  const contactId = biginContactIdOf(facts);
  if (!contactId) return fail(422, 'This lead has no contact in Bigin yet, so a deal cannot be attached to it');

  // ---- owner: the rep themself; for an admin, whoever owns the lead -----------
  const ownerEmail = admin ? leadOwnerEmail(facts) || user.email || user.ownerEmail : user.ownerEmail;
  const ownerId = await ownerResolver.resolveOwnerId(ownerEmail, { contactId });
  if (!ownerId && !admin) {
    return fail(422, `No active Bigin user has the email ${ownerEmail}. Ask an admin to check your owner email.`);
  }

  const record = buildDealRecord(meta, {
    name,
    stage,
    contactId,
    pitchFields: pitch.fields,
    ownerId,
    closingDate,
    amount,
    description,
  });

  const dupKey = `${contactId}|${name.toLowerCase()}|${stage}`;
  const prior = recentCreate(dupKey);
  if (prior) {
    return fail(409, 'This deal was created a moment ago — refresh the page to see it', { zohoId: prior.zohoId });
  }
  if (creating.has(contactId)) {
    return fail(409, 'A deal for this lead is already being saved — wait a moment and refresh');
  }

  creating.add(contactId);
  let res;
  try {
    res = await zoho.createRecord(MODULE, record);
    if (res.ok) recentCreates.set(dupKey, { zohoId: res.id, at: Date.now() });
  } finally {
    creating.delete(contactId);
  }

  if (!res.ok) {
    // A rejected picklist value usually means the options moved in Bigin.
    invalidateDealFields();
    audit('create-rejected', { by: actor(user), phoneKey, contactId, stage, error: res.error });
    return fail(502, `Bigin rejected the deal: ${res.error}`);
  }

  audit('created', {
    by: actor(user),
    zohoId: res.id,
    phoneKey,
    contactId,
    stage,
    ownerId: ownerId || null,
    pitched,
    courseCategory: input.courseCategory || null,
  });
  const deal = await mirror(res.id);
  return { status: 201, body: { success: true, zohoId: res.id, deal } };
}

// ---------------------------------------------------------------------------
// Edit the pitch on an existing deal
// ---------------------------------------------------------------------------

async function updateDealPitch(user, zohoId, input = {}) {
  const id = String(zohoId || '');
  if (!/^\d+$/.test(id)) return fail(400, 'Invalid deal id');

  const keys = ['pitched', 'pitchedDate', 'courseCategory'].filter((k) =>
    Object.prototype.hasOwnProperty.call(input, k)
  );
  if (!keys.length) return fail(400, 'Nothing to update: send pitched, pitchedDate or courseCategory');

  const deal = await Deal.findOne(
    { zohoId: id },
    { ownerEmail: 1, pitched: 1, pitchedDate: 1, courseCategory: 1 }
  ).lean();
  if (!deal) return fail(404, 'Deal not found');
  if (!isAdmin(user) && (!lower(user.ownerEmail) || lower(deal.ownerEmail) !== lower(user.ownerEmail))) {
    return fail(403, 'You can only edit your own deals');
  }

  const { meta, failure } = await loadMeta();
  if (failure) return failure;

  // Judge the date rule against the deal as it WILL be, not just the request:
  // sending only a date for a deal already marked pitched is fine. Only when
  // the request touches the pitch itself — a course-only edit must still work
  // on a deal someone ticked in Bigin without a date (Bigin doesn't require one).
  const subset = Object.fromEntries(keys.map((k) => [k, input[k]]));
  if (keys.includes('pitched') || keys.includes('pitchedDate')) {
    const willBePitched = keys.includes('pitched') ? input.pitched : deal.pitched === true;
    const willHaveDate = keys.includes('pitchedDate') ? !blank(input.pitchedDate) : Boolean(deal.pitchedDate);
    if (willBePitched === true && !willHaveDate) {
      return fail(400, 'Pitched date is required when the deal is marked as pitched');
    }
    if (willBePitched !== true && keys.includes('pitchedDate') && !blank(input.pitchedDate)) {
      return fail(400, 'Tick "Pitched" before setting a pitched date');
    }
  }

  const pitch = pitchFields(subset, meta, { keepCourse: deal.courseCategory || null });
  if (pitch.error) return fail(400, pitch.error);

  const res = await zoho.updateRecord(MODULE, id, pitch.fields);
  if (!res.ok) {
    // Deleted in Bigin since this page loaded? Bigin answers a read of a deleted
    // record with an empty 204 — a FAILED read proves nothing, so only an
    // answered-and-empty one counts. Drop it now rather than at the next poll.
    const check = await zoho.apiGet(`/${MODULE}/${id}`);
    const gone = check.ok && !(check.json && Array.isArray(check.json.data) && check.json.data.length);
    if (gone) {
      await require('./dealPrune').removeDeals([id]);
      audit('update-rejected', { by: actor(user), zohoId: id, error: 'deleted in Bigin' });
      return fail(410, 'This deal was deleted in Bigin. It has been removed from the dashboard.');
    }
    invalidateDealFields();
    audit('update-rejected', { by: actor(user), zohoId: id, error: res.error });
    return fail(502, `Bigin rejected the change: ${res.error}`);
  }
  audit('pitch-updated', {
    by: actor(user),
    zohoId: id,
    from: { pitched: deal.pitched, pitchedDate: deal.pitchedDate, courseCategory: deal.courseCategory },
    to: subset,
  });

  const updated = await mirror(id);
  return { status: 200, body: { success: true, zohoId: id, deal: updated } };
}

module.exports = {
  createDeal,
  updateDealPitch,
  buildDealRecord,
  pitchFields,
  isDate,
  latestToday,
  // Tests only: forget the Bigin users list, as at boot.
  _resetUsersForTests: () => {
    ownerResolver._resetForTests();
    creating.clear();
    recentCreates.clear();
  },
};
