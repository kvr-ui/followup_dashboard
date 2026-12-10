// Email -> Bigin user id, for the Owner of a deal the dashboard creates.
//
// The obvious source, Bigin's /users, needs the ZohoBigin.users.READ scope —
// and the production token does not carry it ("invalid oauth scope", seen on
// 2026-12-10). Re-issuing the token is the clean fix, but every Bigin record
// already carries `Owner: { id, name, email }`, so the id is learned from data
// the token CAN read, cheapest first:
//
//   1. memory            what an earlier lookup learned (TTL)
//   2. /users            only while the token has the scope — after a refusal
//                        it is not asked again for USERS_RETRY_MS
//   3. the mirror        Deal.ownerId / Contact.ownerId, stored on every sync
//   4. the lead itself   the lead's Bigin contact record (one read)
//   5. recent deals      one page of Bigin's most recently modified deals
//
// Never guesses: an email no source can place resolves to null, and the caller
// refuses the create for a rep rather than leave the deal on the API user.

const zoho = require('../../../services/zoho');
const Deal = require('../../calls/models/Deal');
const Contact = require('../../leads/models/Contact');

const TTL_MS = 30 * 60 * 1000;
const USERS_RETRY_MS = 60 * 60 * 1000;

const lower = (v) => (v ? String(v).trim().toLowerCase() : '');

let known = new Map(); // email -> { id, at }
let usersRefusedAt = 0;
let recentScannedAt = 0;

function remember(email, id) {
  const key = lower(email);
  if (key && id) known.set(key, { id: String(id), at: Date.now() });
}

function learnFrom(records) {
  for (const r of records || []) if (r && r.Owner && r.Owner.email && r.Owner.id) remember(r.Owner.email, r.Owner.id);
}

const cached = (key) => {
  const hit = known.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? hit.id : null;
};

async function fromUsersApi(key) {
  if (Date.now() - usersRefusedAt < USERS_RETRY_MS) return null;
  const res = await zoho.apiGet('/users?type=ActiveUsers&per_page=200');
  if (!res.ok) {
    usersRefusedAt = Date.now();
    return null;
  }
  for (const u of (res.json && res.json.users) || []) if (u.email && u.id) remember(u.email, u.id);
  return cached(key);
}

async function fromMirror(key) {
  // ownerEmail is stored lower-cased on both collections.
  const deal = await Deal.findOne({ ownerEmail: key, ownerId: { $ne: null } }, { ownerId: 1 }).lean();
  if (deal && deal.ownerId) return deal.ownerId;
  const contact = await Contact.findOne({ ownerEmail: key, ownerId: { $ne: null } }, { ownerId: 1 }).lean();
  return (contact && contact.ownerId) || null;
}

async function fromContact(key, contactId) {
  if (!contactId) return null;
  const res = await zoho.apiGet(`/Contacts/${encodeURIComponent(contactId)}`);
  learnFrom(res.ok && res.json && res.json.data);
  return cached(key);
}

async function fromRecentDeals(key) {
  // One page per TTL at most: an unknown email must not cost a list read per click.
  if (Date.now() - recentScannedAt < TTL_MS) return null;
  recentScannedAt = Date.now();
  const res = await zoho.apiGet('/Deals?per_page=200&sort_by=Modified_Time&sort_order=desc');
  learnFrom(res.ok && res.json && res.json.data);
  return cached(key);
}

/**
 * The Bigin user id for `email`, or null when no source knows it.
 * @param {string} email
 * @param {{contactId?: string}} [hint] the lead's Bigin contact — usually owned by this person
 */
async function resolveOwnerId(email, { contactId } = {}) {
  const key = lower(email);
  if (!key) return null;
  const hit = cached(key);
  if (hit) return hit;

  const id =
    (await fromUsersApi(key)) ||
    (await fromMirror(key)) ||
    (await fromContact(key, contactId)) ||
    (await fromRecentDeals(key));
  if (id) remember(key, id);
  return id || null;
}

module.exports = {
  resolveOwnerId,
  /** Tests only: forget everything learned, as at boot. */
  _resetForTests: () => {
    known = new Map();
    usersRefusedAt = 0;
    recentScannedAt = 0;
  },
  /** For the setup check: is /users currently refused? */
  usersApiRefused: () => Date.now() - usersRefusedAt < USERS_RETRY_MS,
};
