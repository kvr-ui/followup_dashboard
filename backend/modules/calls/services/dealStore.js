const zoho = require('../../../services/zoho');
const Task = require('../../../models/Task');
const Deal = require('../models/Deal');
const Call = require('../models/Call');
const { phoneKey } = require('../../../utils/phone');
const { canonicalSource, metaLeadId } = require('../../ads/services/leadSourceName');
const env = require('../../../config/env');
const { pitchApiNames } = require('../../deals/services/dealFields');

const WON_STAGE = env.BIGIN_WON_STAGE;
const LOST_STAGE = process.env.BIGIN_LOST_STAGE || 'Closed without Sale';

// Which calls do we spend money transcribing?
//   won    -> only calls on deals that closed with a sale   (cheapest)
//   closed -> won + lost                                     (enables comparison)
//   all    -> every recorded call                            (full coverage)
const SCOPE = env.TRANSCRIBE_SCOPE;
const MIN_DURATION = env.TELECMI_MIN_DURATION_SEC;

function outcomeOf(stage) {
  if (stage === WON_STAGE) return 'won';
  if (stage === LOST_STAGE) return 'lost';
  if (/^closed won$/i.test(stage || '')) return 'won';
  if (/^closed lost$/i.test(stage || '')) return 'lost';
  return 'open';
}

/** Should this call be transcribed, given our scope setting? */
function shouldTranscribe(call) {
  if (!call.hasRecording || call.duration < MIN_DURATION) return false;
  // A Bigin-only row's "recording" is a Zoho PhoneBridge URL, which needs an OAuth scope
  // we don't hold. Its audio arrives via TeleCMI's outgoing feed, which adopts the row and
  // attaches a `filename` — only then is it transcribable. Every requeue path (deal
  // update, pipeline audit, requeueSkipped) goes through here, so guard it once.
  if (call.source === 'bigin' && !call.filename) return false;
  if (SCOPE === 'all') return true;
  if (SCOPE === 'closed') return call.outcome === 'won' || call.outcome === 'lost';
  return call.outcome === 'won';
}

/**
 * Resolve a Bigin contact id to a phone (our leads DB first, then Bigin).
 * null = there is no phone; { failed: true } = Bigin could not be read, so we
 * don't know — the caller must not treat that as "no phone".
 */
async function contactPhone(contactId, fallbackName) {
  if (!contactId) return null;

  const lead = await Task.findOne(
    { 'body.Who_Id.id': String(contactId) },
    { phone: 1, 'body.Who_Id': 1 }
  ).lean();

  const who = (lead && lead.body && lead.body.Who_Id) || {};
  const phone = (lead && lead.phone) || who.phone;
  if (phone) return { phone, name: who.name || fallbackName || null };

  const c = await zoho.getContact(contactId); // throttled + cached
  if (!c.ok) return { failed: true, phone: null, name: fallbackName || null };
  if (c.phone) return { phone: c.phone, name: c.name || fallbackName || null };
  return null;
}

// contact id -> { leadSource, socialLeadId }. A channel is a property of the
// PERSON, and a person's deals are re-upserted on every stage change, so without
// this every drag across the pipeline would buy the same contact record again.
// Bounded: the poll can walk thousands of deals in one run, and an unbounded Map
// on a long-lived process is a leak, not a cache.
const SOURCE_CACHE_MAX = 5000;
const sourceCache = new Map();

/**
 * The contact's channel, for denormalising onto the deal.
 *
 * Returns `null` — not an object of nulls — when the channel cannot be
 * established (no contact, Zoho unconfigured, read failed). That distinction is
 * load-bearing: the caller writes NOTHING on null, so a transient API failure
 * leaves the previously-stored source intact instead of blanking a deal that was
 * correctly attributed yesterday.
 */
async function contactSource(contactId) {
  if (!contactId) return null;
  const key = String(contactId);
  if (sourceCache.has(key)) return sourceCache.get(key);

  const c = await zoho.getContact(key);
  if (!c.ok) return null;

  const raw = c.leadSource || null;
  const resolved = {
    leadSource: raw,
    leadSourceKey: canonicalSource(raw),
    socialLeadId: metaLeadId(c.socialLeadId),
  };

  // Oldest-first eviction. Deals arrive roughly in contact order during a poll,
  // so the entries about to fall out are the ones least likely to recur.
  if (sourceCache.size >= SOURCE_CACHE_MAX) {
    sourceCache.delete(sourceCache.keys().next().value);
  }
  sourceCache.set(key, resolved);
  return resolved;
}

/** Read the full Bigin deal record. Carries what the webhook payload omits. */
async function fetchDealRecord(dealId) {
  if (!dealId) return null;
  const r = await zoho.apiGet(`/Deals/${dealId}`);
  return (r.ok && r.json && r.json.data && r.json.data[0]) || null;
}

/**
 * What was sold on this deal.
 *
 * The team attaches products in the pipeline, and Bigin stores them in the
 * `Associated_Products` SUBFORM on the deal — not the `/Products` related list
 * we used to read. The subform is also where the money is (list price, quantity,
 * discount, line total), so it's the only source that can answer "which product
 * actually earns".
 *
 * Neither one arrives in the webhook, so this costs a read by deal id.
 */
function productsFromRecord(rec) {
  const rows = (rec && rec.Associated_Products) || [];
  return rows.map((p) => ({
    id: String((p.Product && p.Product.id) || p.id),
    name: (p.Product && p.Product.name) || null,
    quantity: Number(p.Quantity || 0),
    listPrice: Number(p.List_Price || 0),
    discount: Number(p.Discount_Amount || 0),
    total: Number(p.Total || 0), // what the customer actually pays for this line
  }));
}

async function fetchProducts(dealId) {
  return productsFromRecord(await fetchDealRecord(dealId));
}

// owner id -> {email, name}. A handful of salespeople own thousands of deals, so
// this must be cached: uncached, it would be an extra API call on every deal.
const ownerCache = new Map();

/** Bigin writes an unset picklist as the literal "-None-". That is not a reason. */
function cleanReason(v) {
  if (!v) return null;
  const s = String(v).trim();
  return !s || s === '-None-' ? null : s;
}

/**
 * Bigin currency field -> number|null.
 *
 * Not `Number(v) || null`: an instalment genuinely set to 0 is a fact ("nothing
 * left to pay"), and collapsing it to null would make a settled deal look
 * unrecorded — and 0 is exactly how a lead leaves the pending-instalments list.
 * Only a missing/empty/non-numeric value is null.
 */
function cleanMoney(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Bigin checkbox -> true/false; null when the record never carried the field. */
function cleanBool(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  return /^(true|1|yes)$/i.test(String(v));
}

/** Bigin date -> "YYYY-MM-DD" or null. */
function cleanDate(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || ''));
  return m ? m[1] : null;
}

/**
 * The three pitch fields off one Bigin record, by their resolved API names.
 *
 * null — not an object of nulls — when the record never carried the Pitched
 * field (a webhook payload, or a record read that failed). The caller then
 * writes NOTHING, so a transient Bigin failure can't erase a pitch a rep saved.
 */
function pitchFrom(rec, names) {
  if (!rec || rec[names.pitched] === undefined) return null;
  const course = rec[names.courseCategory];
  return {
    pitched: cleanBool(rec[names.pitched]),
    pitchedDate: cleanDate(rec[names.pitchedDate]),
    // Same "-None-" convention; a multi-select picklist arrives as an array.
    courseCategory: cleanReason(Array.isArray(course) ? course.join(', ') : course),
  };
}

/**
 * Fill in everything the webhook payload didn't carry.
 *
 * Zoho Flow only sends the fields mapped into the Flow, so every CUSTOM field is
 * missing: `Reasons` (why it was lost), `Up_Scale` (what it was upsold to),
 * `Installment` (the balance still owed), and the `Associated_Products` subform.
 * The owner's email is missing too.
 *
 * All of them live on the deal RECORD, so one read gets the lot:
 *
 *   - products    : every CLOSED deal (the subform is the only source)
 *   - owner email : cached by owner id — one call per NEW salesperson
 *   - lost reason : LOST deals whose payload omitted the field
 *   - up-scale    : any deal whose payload omitted the field
 *   - installment : any deal whose payload omitted the field
 *   - closing date, amount : any deal whose payload omitted them
 *   - pitch       : any deal whose payload omitted the Pitched field
 *                   (Pitched / Pitched Date / Course Category travel together)
 *
 * A closed deal needs the record for products regardless, so the others are
 * free — one API call either way.
 *
 * When that read FAILS, every field that depended on it is left out of the
 * result (not returned as null/[]), so the caller keeps what is already stored.
 */
async function hydrate(raw, outcome) {
  const owner = raw.Owner || {};
  const ownerId = owner.id ? String(owner.id) : null;
  const closed = outcome === 'won' || outcome === 'lost';

  let email = owner.email ? String(owner.email).toLowerCase() : null;
  let name = owner.name || null;
  let reason = cleanReason(raw.Reasons);
  let upScale = cleanReason(raw.Up_Scale); // same "-None-" convention
  let installment = cleanMoney(raw.Installment); // currency, not a picklist
  let closingDate = cleanDate(raw.Closing_Date);
  let amount = Number(raw.Amount) || 0;
  let products = [];
  const names = await pitchApiNames();
  let pitch = pitchFrom(raw, names);
  let readFailed = false;

  // The poll path seeds the cache, so the webhook path usually pays nothing.
  if (email && ownerId) ownerCache.set(ownerId, { email, name });
  if (!email && ownerId && ownerCache.has(ownerId)) {
    const hit = ownerCache.get(ownerId);
    email = hit.email;
    name = name || hit.name;
  }

  // `undefined` means the payload never had the field (webhook). An explicit
  // null/"-None-" means Bigin told us the picklist is empty — don't ask again.
  const needReason = outcome === 'lost' && raw.Reasons === undefined;
  const needUpScale = raw.Up_Scale === undefined;
  const needInstallment = raw.Installment === undefined;
  // Absent, or written in a format we can't read.
  const needClosing = raw.Closing_Date === undefined || Boolean(raw.Closing_Date && !closingDate);
  const needAmount = raw.Amount === undefined;
  const needPitch = raw[names.pitched] === undefined;
  const needOwner = !email;
  const needProducts = closed;

  if ((needOwner || needReason || needUpScale || needInstallment || needClosing || needAmount || needPitch || needProducts) && raw.id) {
    const rec = await fetchDealRecord(raw.id);
    if (rec) {
      if (needOwner && rec.Owner && rec.Owner.email) {
        email = String(rec.Owner.email).toLowerCase();
        name = name || rec.Owner.name || null;
        if (ownerId) ownerCache.set(ownerId, { email, name });
      }
      if (needReason) reason = cleanReason(rec.Reasons);
      if (needUpScale) upScale = cleanReason(rec.Up_Scale);
      if (needInstallment) installment = cleanMoney(rec.Installment);
      if (needClosing) closingDate = cleanDate(rec.Closing_Date);
      if (needAmount) amount = Number(rec.Amount) || 0;
      if (needPitch) pitch = pitchFrom(rec, names);
      if (needProducts) products = productsFromRecord(rec);
    } else {
      readFailed = true;
    }
  }

  const fields = {
    ownerEmail: email,
    ownerName: name,
    closingDate,
    amount,
    products,
    upScale,
    installment,
    // A won deal has no loss reason, whatever Bigin has lying in the field.
    lostReason: outcome === 'lost' ? reason : null,
  };
  if (readFailed) {
    if (needOwner) delete fields.ownerEmail;
    if (!name) delete fields.ownerName;
    if (needClosing) delete fields.closingDate;
    if (needAmount) delete fields.amount;
    if (needProducts) delete fields.products;
    if (needUpScale) delete fields.upScale;
    if (needInstallment) delete fields.installment;
    if (needReason) delete fields.lostReason;
  }
  return { fields, pitch };
}

/**
 * Store/refresh a deal from a Bigin record, then re-tag that contact's calls
 * with the outcome and queue any that now qualify for transcription.
 */
async function upsertDeal(raw, source = 'poll') {
  const contactId = raw.Contact_Name && raw.Contact_Name.id;
  const resolved = await contactPhone(contactId, raw.Contact_Name && raw.Contact_Name.name);

  const outcome = outcomeOf(raw.Stage);
  const extra = await hydrate(raw, outcome);
  const channel = await contactSource(contactId);

  const doc = {
    zohoId: String(raw.id),
    name: raw.Deal_Name || null,
    stage: raw.Stage || null,
    outcome,
    ...extra.fields, // closing date, amount, products, lostReason, upScale, installment, owner — only what is known
    contactId: contactId ? String(contactId) : null,
    contactName: (resolved && resolved.name) || (raw.Contact_Name && raw.Contact_Name.name) || null,
    contactPhone: (resolved && resolved.phone) || null,
    contactPhoneKey: phoneKey((resolved && resolved.phone) || null),
    modifiedTime: raw.Modified_Time ? new Date(raw.Modified_Time) : new Date(),
    source,
  };

  // The contact read failed: keep the stored phone, unless the deal has moved to
  // a different contact — then the stored phone belongs to someone else.
  if (resolved && resolved.failed) {
    const prev = await Deal.findOne({ zohoId: doc.zohoId }, { contactId: 1 }).lean();
    if (!prev || prev.contactId === doc.contactId) {
      delete doc.contactPhone;
      delete doc.contactPhoneKey;
      if (!doc.contactName) delete doc.contactName;
    }
  }

  // Only when Bigin sent it, so a thin record never blanks a known date.
  if (raw.Created_Time) doc.createdTime = new Date(raw.Created_Time);

  // Spread only when the channel was actually established. Assigning nulls here
  // would let one failed contact read erase an attribution — and this runs on
  // every stage change, so it would erase it repeatedly and invisibly.
  if (channel) Object.assign(doc, channel);
  // Same rule for the pitch: unknown means "leave what we have".
  if (extra.pitch) Object.assign(doc, extra.pitch);
  // The owner's Bigin user id — kept so the deal form can assign new deals.
  if (raw.Owner && raw.Owner.id) doc.ownerId = String(raw.Owner.id);

  const deal = await Deal.findOneAndUpdate({ zohoId: doc.zohoId }, doc, {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
  });

  const tagged = await tagCallsForDeal(deal);

  // The journeys view is served from a snapshot — drop it so a newly closed deal
  // shows up on the next page load instead of after the TTL.
  require('./journeyCache').invalidate();

  return { deal, tagged };
}

/**
 * Attach the deal + outcome to every call for that contact, and queue transcription.
 *
 * Only CLOSED deals tag calls. An "open" deal must never overwrite a won/lost
 * tag — a contact can have several deals (e.g. one closed, one still open), and
 * the open one moving through stages would otherwise wipe out the real outcome.
 */
async function tagCallsForDeal(deal) {
  if (deal.outcome !== 'won' && deal.outcome !== 'lost') return 0;
  const k = deal.contactPhoneKey || phoneKey(deal.contactPhone);
  if (!k) return 0;

  // Indexed equality on the call's precomputed phone keys (any leg matched) —
  // replaces three regex-suffix scans of the whole calls collection.
  const calls = await Call.find({ phoneKeys: k });

  const embedded = {
    id: deal.zohoId,
    name: deal.name,
    stage: deal.stage,
    closingDate: deal.closingDate,
    amount: deal.amount,
    ownerName: deal.ownerName,
    ownerEmail: deal.ownerEmail,
    contactId: deal.contactId,
    contactName: deal.contactName,
    lostReason: deal.lostReason || null,
  };

  let n = 0;
  for (const call of calls) {
    call.deal = embedded;
    call.outcome = deal.outcome;
    call.isClosedWon = deal.outcome === 'won';

    // Don't disturb finished/in-flight work.
    if (call.transcriptionStatus !== 'done' && call.transcriptionStatus !== 'processing') {
      call.transcriptionStatus = shouldTranscribe(call) ? 'pending' : 'skipped';
    }
    await call.save();
    n += 1;
  }
  return n;
}

/** Pull deals modified since a given time (reconcile poll / safety net). */
async function fetchDealsModifiedSince(since) {
  const deals = [];
  let page = 1;

  for (;;) {
    const r = await zoho.apiGet(`/Deals?per_page=200&page=${page}&sort_by=Modified_Time&sort_order=desc`);
    if (!r.ok) throw new Error(r.error || 'Failed to fetch deals');
    const rows = (r.json && r.json.data) || [];
    if (!rows.length) break;

    let reachedOlder = false;
    for (const d of rows) {
      const mt = new Date(d.Modified_Time || d.Created_Time).getTime();
      if (mt < since) {
        reachedOlder = true;
        break;
      }
      deals.push(d);
    }
    if (reachedOlder || !r.json.info || !r.json.info.more_records) break;
    page += 1;
  }
  return deals;
}

/**
 * Every open deal in Bigin that is attached to a contact.
 *
 * Reads the whole Deals list (about 45 pages) because Bigin's list endpoint has
 * no stage filter. Contact-less deals are dropped: nothing can attribute them
 * to a person, so no screen and no downstream system can use them.
 */
async function fetchOpenDealsWithContact() {
  const open = [];
  let page = 1;
  for (;;) {
    const r = await zoho.apiGet(`/Deals?per_page=200&page=${page}`);
    if (!r.ok) throw new Error(r.error || `Failed to fetch deals page ${page}`);
    const rows = (r.json && r.json.data) || [];
    for (const d of rows) {
      if (outcomeOf(d.Stage) === 'open' && d.Contact_Name && d.Contact_Name.id) open.push(d);
    }
    if (!rows.length || !r.json.info || !r.json.info.more_records) break;
    page += 1;
  }
  return open;
}

/**
 * Bring the mirror's OPEN deals level with Bigin.
 *
 * The reconcile poll only sees deals modified after its cursor, and the July
 * backfill imported closed deals only — so an open deal that nobody touched
 * since before the poll started never arrived. Campaigns Core reads this copy to
 * decide who is "active in sales", so a missing open deal is a person who can be
 * messaged while a rep is still working them (79 such deals on 2026-10-22).
 *
 * Only deals that are absent, or whose Bigin Modified_Time differs from the
 * copy, are upserted — a re-run of an up-to-date mirror costs one list read.
 */
async function resyncOpenDeals({ dryRun = false, log = () => {} } = {}) {
  if (!zoho.isConfigured()) return { skipped: true };

  const open = await fetchOpenDealsWithContact();
  const ids = open.map((d) => String(d.id));
  const have = await Deal.find({ zohoId: { $in: ids } }, { zohoId: 1, modifiedTime: 1 }).lean();
  const modifiedById = new Map(have.map((d) => [d.zohoId, d.modifiedTime ? new Date(d.modifiedTime).getTime() : 0]));

  const missing = [];
  const changed = [];
  for (const d of open) {
    const known = modifiedById.get(String(d.id));
    if (known === undefined) missing.push(d);
    else if (d.Modified_Time && new Date(d.Modified_Time).getTime() !== known) changed.push(d);
  }
  log(`[open deals] Bigin ${open.length} open with a contact — mirror has ${have.length}, missing ${missing.length}, changed ${changed.length}`);

  let upserted = 0;
  if (!dryRun) {
    for (const d of [...missing, ...changed]) {
      await upsertDeal(d, 'poll');
      upserted += 1;
    }
  }
  return { skipped: false, bigin: open.length, mirror: have.length, missing: missing.length, changed: changed.length, upserted };
}

module.exports = {
  upsertDeal,
  fetchDealRecord,
  fetchProducts,
  tagCallsForDeal,
  fetchDealsModifiedSince,
  fetchOpenDealsWithContact,
  resyncOpenDeals,
  pitchFrom,
  shouldTranscribe,
  outcomeOf,
  SCOPE,
  WON_STAGE,
  LOST_STAGE,
};
