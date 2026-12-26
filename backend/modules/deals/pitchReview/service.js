// Pitch reviews: when to (re)review a pitched deal, and storing the result.
//
//   reviewDeal(zohoId, opts)   review one deal now (worker, CLI, refresh button)
//   reviewPending(opts)        the worker tick: every open pitched deal whose inputs moved
//   getReview(user, zohoId)    the API read, with the same ownership rule as deal edits
//
// Cost rules, in the order they are applied:
//   1. Only OPEN deals marked Pitched. A won deal needs no plan; a lost one is
//      reviewed on demand only.
//   2. A cheap local check first: if nothing about the deal or its calls changed
//      since the last check, nothing is read — not even Bigin.
//   3. Then the input fingerprint: same calls, notes, transcripts, deal fields,
//      script and prompt => same review, no model call.
//   4. A transcript still being produced for a recent call defers the review,
//      so the deal is reviewed once with the whole call rather than twice.
//   5. MAX_ATTEMPTS failures of one input set and it stops — until a new call
//      changes the inputs. Provider-side faults never spend that budget.
//
// Bigin is only read (see evidence.js). Nothing here writes to Bigin.

const Deal = require('../../calls/models/Deal');
const Call = require('../../calls/models/Call');
const PitchReview = require('../models/PitchReview');
const { isAdmin } = require('../../../utils/owner');
const env = require('../../../config/env');
const P = require('./playbook');
const evidence = require('./evidence');
const reviewer = require('./reviewer');

const ENABLED = () => env.bool('PITCH_REVIEW_ENABLED', false);
const MAX_ATTEMPTS = env.num('PITCH_REVIEW_MAX_ATTEMPTS', 3);
const LEASE_MS = 10 * 60 * 1000;
// A call still being transcribed this recently holds the review back.
const TRANSCRIPT_WAIT_MS = env.num('PITCH_REVIEW_TRANSCRIPT_WAIT_MIN', 180) * 60 * 1000;
// Even with no local change, re-read Bigin notes this often (a rep may edit a note).
const RECHECK_MS = env.num('PITCH_REVIEW_RECHECK_HOURS', 24) * 3600 * 1000;
// Manual refresh may force a paid re-run at most this often per deal.
const FORCE_COOLDOWN_MS = 10 * 60 * 1000;
// Minimum evidence worth a model call: one transcript, or notes with substance.
const MIN_NOTE_CHARS = 40;

const DEAL_FIELDS = {
  zohoId: 1,
  name: 1,
  stage: 1,
  outcome: 1,
  pitched: 1,
  pitchedDate: 1,
  courseCategory: 1,
  ownerEmail: 1,
  ownerName: 1,
  contactId: 1,
  contactPhoneKey: 1,
  updatedAt: 1,
};

const lower = (v) => (v ? String(v).trim().toLowerCase() : '');

/** Take the deal's lease. null when another worker holds a fresh one. */
async function claim(deal) {
  const now = new Date();
  try {
    return await PitchReview.findOneAndUpdate(
      {
        dealZohoId: deal.zohoId,
        $or: [{ leaseAt: null }, { leaseAt: { $lt: new Date(now - LEASE_MS) } }],
      },
      {
        $set: { leaseAt: now },
        $setOnInsert: { status: 'pending' },
      },
      { upsert: true, new: true }
    ).lean();
  } catch (err) {
    // Upsert raced an existing, leased document: someone else has it.
    if (err && err.code === 11000) return null;
    throw err;
  }
}

const release = (zohoId, set = {}, extra = {}) =>
  PitchReview.updateOne({ dealZohoId: zohoId }, { $set: { leaseAt: null, ...set }, ...extra });

// What an earlier review keeps once a newer one replaces it.
const HISTORY_FIELDS = [
  'reviewedAt',
  'status',
  'pitchCompletion',
  'scriptAdherence',
  'leadTemperature',
  'temperatureReason',
  'summary',
  'riskFlags',
  'nextCall',
];
const HISTORY_MAX = 20;

/** The update that files the review being replaced under `history`; {} for a first review. */
function historyPush(held) {
  if (!held || !held.reviewedAt) return {};
  const entry = Object.fromEntries(HISTORY_FIELDS.map((k) => [k, held[k] ?? null]));
  return { $push: { history: { $each: [entry], $slice: -HISTORY_MAX } } };
}

/**
 * Once Hot, a lead stays Hot: a later review never moves it down, whatever the new
 * calls say (business rule, Dec 2026). Everything else — summary, risks, the next-call
 * plan — still comes from the new review. Closing the deal hides it (see present).
 */
function keepHot(held, review) {
  if (!held || held.leadTemperature !== 'hot' || review.leadTemperature === 'hot') return review;
  return { ...review, leadTemperature: 'hot', temperatureReason: held.temperatureReason || null };
}

const isClosed = (deal) => deal.outcome === 'won' || deal.outcome === 'lost';

/** Who/what the review belongs to — refreshed on every write so filters stay right. */
const identity = (deal) => ({
  contactId: deal.contactId || null,
  contactPhoneKey: deal.contactPhoneKey || null,
  ownerEmail: lower(deal.ownerEmail) || null,
  courseCategory: deal.courseCategory || null,
  courseTrack: P.courseTrack(deal.courseCategory),
  product: P.productFor(deal.courseCategory).key,
});

/**
 * Review one deal.
 * @param {string} zohoId
 * @param {{force?:boolean, dryRun?:boolean, meter?:Function, log?:Function}} opts
 *   force   re-run the model even if the inputs are unchanged
 *   dryRun  gather + review, return the result, write NOTHING (CLI preview)
 * @returns {{ ok, outcome, review?, error?, providerFault? }}
 *   outcome: reviewed | unchanged | deferred | insufficient_evidence | not_pitched |
 *            busy | exhausted | failed
 */
async function reviewDeal(zohoId, { force = false, dryRun = false, meter, log = () => {} } = {}) {
  const deal = await Deal.findOne({ zohoId: String(zohoId) }, DEAL_FIELDS).lean();
  if (!deal) return { ok: false, outcome: 'failed', error: 'Deal not found' };
  if (deal.pitched !== true) return { ok: false, outcome: 'not_pitched', error: 'Deal is not marked Pitched' };

  const ev = await evidence.gatherEvidence(deal);
  if (!ev.ok) return { ok: false, outcome: 'failed', error: ev.error, providerFault: true };

  // The version of the deal's product script: editing f2f.md re-reviews F2F deals only.
  const scriptVersion = P.productFor(deal.courseCategory).version;
  const inputsHash = evidence.fingerprint({ deal, log: ev.log, scriptVersion, promptVersion: P.PROMPT_VERSION });

  if (dryRun) {
    const r = await reviewer.review({ deal, evidenceText: ev.text, meter: meter || (() => {}) });
    return r.ok
      ? { ok: true, outcome: 'reviewed', review: { ...r.review, evidence: ev.stats, inputsHash }, evidenceText: ev.text }
      : { ok: false, outcome: 'failed', error: r.error, providerFault: r.providerFault };
  }

  const held = await claim(deal);
  if (!held) return { ok: false, outcome: 'busy', error: 'Another review of this deal is running' };

  const now = new Date();
  // Failures are counted against the input set they happened on (attemptsHash),
  // never folded into inputsHash: a deal with a good review whose NEW inputs
  // fail must keep retrying, not be mistaken for "unchanged".
  const priorFailures = held.attemptsHash === inputsHash ? held.attempts || 0 : 0;
  try {
    const reviewed = held.status === 'ready' || held.status === 'insufficient_evidence';
    if (!force && reviewed && held.inputsHash === inputsHash) {
      await release(deal.zohoId, { checkedAt: now, ...identity(deal) });
      return { ok: true, outcome: 'unchanged' };
    }
    if (!force && priorFailures >= MAX_ATTEMPTS) {
      await release(deal.zohoId, { checkedAt: now, ...identity(deal) });
      return { ok: true, outcome: 'exhausted' };
    }

    // A recent call is still being transcribed: wait for it rather than pay twice.
    const recentPending = ev.pendingTranscripts.some(
      (e) => e.startedAt && now - new Date(e.startedAt) < TRANSCRIPT_WAIT_MS
    );
    if (recentPending && !force) {
      await release(deal.zohoId, { checkedAt: now, ...identity(deal) });
      log(`[pitch-review] ${deal.zohoId} deferred — a transcript is still in progress`);
      return { ok: true, outcome: 'deferred' };
    }

    const noteChars = ev.log.reduce((n, e) => n + (evidence.usefulNote(e.note) ? e.note.length : 0), 0);
    if (!ev.stats.transcribedCalls && noteChars < MIN_NOTE_CHARS) {
      await release(
        deal.zohoId,
        {
          status: 'insufficient_evidence',
          pitchCompletion: 'unverified',
          scriptAdherence: null,
          summary:
            'Marked Pitched, but there is no call transcript and no substantial Bigin call note to verify the pitch. Log the call notes in Bigin, or make sure the call was recorded.',
          stages: [],
          objections: [],
          riskFlags: [],
          nextCall: null,
          evidence: ev.stats,
          inputsHash,
          scriptVersion,
          promptVersion: P.PROMPT_VERSION,
          attempts: 0,
          attemptsHash: null,
          error: null,
          checkedAt: now,
          reviewedAt: now,
          ...identity(deal),
        },
        historyPush(held)
      );
      return { ok: true, outcome: 'insufficient_evidence' };
    }

    const r = await reviewer.review({ deal, evidenceText: ev.text, meter });
    if (!r.ok) {
      await release(deal.zohoId, {
        // Keep the last good review on screen; only a never-reviewed deal shows "failed".
        status: held.reviewedAt ? held.status : 'failed',
        error: String(r.error || 'review failed').slice(0, 300),
        attemptsHash: inputsHash,
        // A provider fault (outage, rate limit, bad key) is not this deal's fault.
        attempts: r.providerFault ? priorFailures : priorFailures + 1,
        checkedAt: now,
        ...identity(deal),
      });
      return { ok: false, outcome: 'failed', error: r.error, providerFault: Boolean(r.providerFault) };
    }

    const doc = {
      status: 'ready',
      ...keepHot(held, r.review),
      evidence: ev.stats,
      inputsHash,
      scriptVersion,
      promptVersion: P.PROMPT_VERSION,
      model: reviewer.MODEL,
      usage: r.usage || null,
      attempts: 0,
      attemptsHash: null,
      error: null,
      checkedAt: now,
      reviewedAt: now,
      ...identity(deal),
    };
    await release(deal.zohoId, doc, historyPush(held));
    return { ok: true, outcome: 'reviewed', review: doc };
  } catch (err) {
    await release(deal.zohoId, { error: String(err.message).slice(0, 300) }).catch(() => {});
    throw err;
  }
}

/**
 * Open pitched deals whose review is missing, out of date, or due a recheck.
 * The local-change test is cheap (two indexed reads); Bigin is only read for
 * deals that pass it.
 */
async function dueDeals({ limit }) {
  const deals = await Deal.find({ pitched: true, outcome: 'open' }, DEAL_FIELDS).lean();
  if (!deals.length) return [];
  const reviews = await PitchReview.find(
    { dealZohoId: { $in: deals.map((d) => d.zohoId) } },
    { dealZohoId: 1, status: 1, checkedAt: 1, scriptVersion: 1, promptVersion: 1, attempts: 1, error: 1, leaseAt: 1 }
  ).lean();
  const byId = new Map(reviews.map((r) => [r.dealZohoId, r]));

  // Newest call activity per lead, in one aggregation.
  const keys = [...new Set(deals.map((d) => d.contactPhoneKey).filter(Boolean))];
  const activity = keys.length
    ? await Call.aggregate([
        { $match: { phoneKeys: { $in: keys } } },
        { $unwind: '$phoneKeys' },
        { $match: { phoneKeys: { $in: keys } } },
        { $group: { _id: '$phoneKeys', last: { $max: '$updatedAt' } } },
      ])
    : [];
  const lastCall = new Map(activity.map((a) => [a._id, a.last]));

  const now = Date.now();
  const due = [];
  for (const d of deals) {
    const r = byId.get(d.zohoId);
    if (!r || r.status === 'pending') {
      due.push({ deal: d, priority: 0 });
      continue;
    }
    if (r.leaseAt && now - new Date(r.leaseAt) < LEASE_MS) continue;
    const checked = r.checkedAt ? new Date(r.checkedAt).getTime() : 0;
    const changed = Math.max(
      d.updatedAt ? new Date(d.updatedAt).getTime() : 0,
      lastCall.has(d.contactPhoneKey) ? new Date(lastCall.get(d.contactPhoneKey)).getTime() : 0
    );
    const outdated = r.scriptVersion !== P.productFor(d.courseCategory).version || r.promptVersion !== P.PROMPT_VERSION;
    // Out of attempts with nothing new: it waits for the daily recheck, or it would be
    // due on every tick and hold a place in the batch that another deal needs.
    const spent = Boolean(r.error) && (r.attempts || 0) >= MAX_ATTEMPTS;
    if (changed > checked) due.push({ deal: d, priority: 1 });
    else if (outdated && !spent) due.push({ deal: d, priority: 2 });
    else if (r.error && (r.attempts || 0) < MAX_ATTEMPTS) due.push({ deal: d, priority: 1 });
    else if (now - checked > RECHECK_MS) due.push({ deal: d, priority: 3 });
  }
  return due
    .sort((a, b) => a.priority - b.priority)
    .slice(0, limit)
    .map((x) => x.deal);
}

/**
 * The worker tick. Bounded and sequential-ish: Sarvam rate-limits, and one deal
 * review is a single request.
 */
async function reviewPending({ limit = 10, concurrency = 2, log = console.log } = {}) {
  if (!ENABLED() || !reviewer.isConfigured()) return { skipped: true };
  const deals = await dueDeals({ limit });
  const tally = { due: deals.length, reviewed: 0, unchanged: 0, deferred: 0, insufficient: 0, busy: 0, failed: 0, providerFaults: 0 };
  let cursor = 0;

  async function worker() {
    for (;;) {
      if (tally.providerFaults >= 2) return; // provider is down — stop firing at it
      const d = deals[cursor];
      cursor += 1;
      if (!d) return;
      try {
        const r = await reviewDeal(d.zohoId, { log });
        if (r.outcome === 'reviewed') tally.reviewed += 1;
        else if (r.outcome === 'unchanged' || r.outcome === 'exhausted') tally.unchanged += 1;
        else if (r.outcome === 'deferred') tally.deferred += 1;
        else if (r.outcome === 'insufficient_evidence') tally.insufficient += 1;
        else if (r.outcome === 'busy') tally.busy += 1;
        else {
          tally.failed += 1;
          if (r.providerFault) tally.providerFaults += 1;
          log(`[pitch-review] ${d.zohoId} failed: ${r.error}`);
        }
      } catch (err) {
        tally.failed += 1;
        log(`[pitch-review] ${d.zohoId} crashed: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, deals.length) }, worker));
  return tally;
}

// ─── API ───────────────────────────────────────────────────────────────────

const fail = (status, message) => ({ status, body: { success: false, message } });

async function authorisedDeal(user, zohoId) {
  const id = String(zohoId || '');
  if (!/^\d+$/.test(id)) return { failure: fail(400, 'Invalid deal id') };
  const deal = await Deal.findOne({ zohoId: id }, DEAL_FIELDS).lean();
  if (!deal) return { failure: fail(404, 'Deal not found') };
  if (!isAdmin(user) && (!lower(user && user.ownerEmail) || lower(deal.ownerEmail) !== lower(user.ownerEmail))) {
    return { failure: fail(403, 'You can only view reviews of your own deals') };
  }
  return { deal };
}

/**
 * How the lead temperature moved, oldest first: one step per change, not per review.
 *   [{ temperature, reason, since }]  `reason` is the latest one given for that step
 */
function temperatureTrail(review) {
  const trail = [];
  for (const r of [...(review.history || []), review]) {
    if (!r.leadTemperature) continue;
    const last = trail[trail.length - 1];
    if (last && last.temperature === r.leadTemperature) last.reason = r.temperatureReason || last.reason;
    else trail.push({ temperature: r.leadTemperature, reason: r.temperatureReason || null, since: r.reviewedAt || null });
  }
  return trail;
}

/**
 * The call plan with its tips for the rep. Risk flags themselves never leave the
 * server; a review from before the tips existed gets the advice for its flags.
 */
function withRepTips({ nextCall, riskFlags }) {
  if (!nextCall) return null;
  if ((nextCall.repTips || []).length) return nextCall;
  const tips = (riskFlags || []).map((code) => P.RISK_FLAGS[code] && P.RISK_FLAGS[code].tip).filter(Boolean);
  return { ...nextCall, repTips: tips.slice(0, 3) };
}

/**
 * What the UI shows: the review minus bookkeeping, plus the vocabulary to label it.
 * A closed deal has no lead temperature NOW: it was sold or it was not. What it was
 * before closing stays readable in `history` and `temperatureTrail`.
 */
function present(review, { closed = false } = {}) {
  if (!review) return null;
  const { leaseAt, inputsHash, __v, _id, riskFlags, ...rest } = review;
  const product = review.product ? P.productByKey(review.product) : null;
  return {
    ...rest,
    ...(closed ? { leadTemperature: null, temperatureReason: null } : {}),
    temperatureTrail: temperatureTrail(review),
    productLabel: product ? product.label : null,
    nextCall: withRepTips(review),
    // Newest first, for reading.
    history: (review.history || []).map(({ riskFlags: hidden, ...h }) => ({ ...h, nextCall: withRepTips({ ...h, riskFlags: hidden }) })).reverse(),
    running: Boolean(leaseAt && Date.now() - new Date(leaseAt) < LEASE_MS),
  };
}

async function getReview(user, zohoId) {
  const { deal, failure } = await authorisedDeal(user, zohoId);
  if (failure) return failure;
  const review = await PitchReview.findOne({ dealZohoId: deal.zohoId }).lean();
  return {
    status: 200,
    body: { success: true, enabled: ENABLED(), pitched: deal.pitched === true, review: present(review, { closed: isClosed(deal) }) },
  };
}

async function refreshReview(user, zohoId) {
  if (!ENABLED()) return fail(503, 'Pitch reviews are turned off on this server (PITCH_REVIEW_ENABLED)');
  if (!reviewer.isConfigured()) return fail(503, 'The AI reviewer is not configured on this server');
  const { deal, failure } = await authorisedDeal(user, zohoId);
  if (failure) return failure;
  if (deal.pitched !== true) return fail(409, 'Mark the deal as Pitched first');

  // Forcing a paid re-run of unchanged inputs: admins only, and not twice in ten minutes.
  const prior = await PitchReview.findOne({ dealZohoId: deal.zohoId }, { reviewedAt: 1 }).lean();
  const force =
    isAdmin(user) && !(prior && prior.reviewedAt && Date.now() - new Date(prior.reviewedAt) < FORCE_COOLDOWN_MS);

  const r = await reviewDeal(deal.zohoId, { force });
  if (r.outcome === 'busy') return fail(409, 'A review of this deal is already running — try again in a minute');
  if (!r.ok && r.outcome === 'failed') {
    return fail(r.providerFault ? 503 : 502, `The review could not be produced: ${r.error}`);
  }
  const review = await PitchReview.findOne({ dealZohoId: deal.zohoId }).lean();
  return { status: 200, body: { success: true, outcome: r.outcome, review: present(review, { closed: isClosed(deal) }) } };
}

/** { zohoId -> { pitchCompletion, scriptAdherence, leadTemperature } } for list views. */
async function completionByDeal(zohoIds) {
  if (!zohoIds.length) return new Map();
  const rows = await PitchReview.find(
    { dealZohoId: { $in: zohoIds }, status: { $in: ['ready', 'insufficient_evidence'] } },
    { dealZohoId: 1, pitchCompletion: 1, scriptAdherence: 1, leadTemperature: 1 }
  ).lean();
  return new Map(rows.map((r) => [r.dealZohoId, r]));
}

module.exports = {
  reviewDeal,
  reviewPending,
  dueDeals,
  getReview,
  refreshReview,
  completionByDeal,
  historyPush,
  keepHot,
  present,
  ENABLED,
};
