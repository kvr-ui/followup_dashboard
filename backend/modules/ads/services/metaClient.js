// The one and only place that builds the Meta connectors (../meta).
//
// The connector deliberately never reads env itself; constructing it from the
// environment is the application's job, and it happens here, once. Everything
// else in the ads module calls the plain async functions below and never holds
// a connector object — so there is one place that knows how the clients are
// built and whether they are configured at all.
//
// SEVERAL AD ACCOUNTS
// -------------------
// META_AD_ACCOUNT_ID takes one id or a comma-separated list (FOCAS runs ads from
// the Official, Prepaid and KIT accounts). The account-scoped reads — campaigns,
// ad sets, ads, creatives, insights — go to EVERY account and come back as one
// list, each item tagged with its `accountId`. The sync stages therefore see the
// union of all accounts, which keeps their prune steps correct: a stage prunes
// against everything Meta reported, never against one account's slice.
//
// Every account is read before anything is returned, and one failing account
// fails the call — a partial union would make the insight prune delete the
// missing account's rows.
//
// Reads that are not account-scoped (leads, lead forms, the token check) use the
// first account's connector; the token is the same for all of them.

const { MetaAdsConnector, MetaRateLimitError } = require('../meta');

let connectors = null;

/** The configured ad account ids, without the `act_` prefix, de-duplicated. */
function accountIds() {
  const raw = process.env.META_AD_ACCOUNT_ID || '';
  const ids = raw
    .split(',')
    // Hosting UIs (Coolify) keep quotes typed around a value as part of it, so
    // `"111,222"` must still read as 111 and 222.
    .map((s) => s.replace(/["'\s]/g, '').replace(/^act_/, ''))
    .filter(Boolean);
  return [...new Set(ids)];
}

/** Are the credentials present? Checked before any sync is attempted. */
function isConfigured() {
  return Boolean(process.env.META_ACCESS_TOKEN && accountIds().length);
}

/** Build (once) and cache one connector per ad account. */
function getClients() {
  if (!connectors) {
    if (!isConfigured()) {
      throw new Error('Meta is not configured (set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID)');
    }
    connectors = accountIds().map((accountId) => ({
      accountId,
      client: new MetaAdsConnector({
        accessToken: process.env.META_ACCESS_TOKEN,
        adAccountId: accountId,
        // Undefined lets the connector pick its own default version.
        apiVersion: process.env.META_API_VERSION || undefined,
      }),
    }));
  }
  return connectors;
}

/** The connector for reads that are not tied to an ad account. */
function primaryClient() {
  return getClients()[0].client;
}

/**
 * Run one account-scoped read on every account, in turn, and concatenate the
 * results with each item tagged by its account. Sequential on purpose: the
 * rate limit is per app + account, and one at a time keeps a big insights pull
 * from tripping several at once.
 */
async function fromEveryAccount(read) {
  const all = [];
  for (const { accountId, client } of getClients()) {
    const items = await read(client);
    for (const item of items || []) all.push({ ...item, accountId });
  }
  return all;
}

/**
 * Is this a Meta rate-limit error (i.e. worth retrying)?
 *
 * The name check is a fallback for errors that crossed a boundary where the
 * prototype chain was lost (e.g. re-thrown as a plain object).
 */
function isRateLimitError(err) {
  if (!err) return false;
  return err instanceof MetaRateLimitError || err.name === 'MetaRateLimitError';
}

// --- Thin pass-throughs -------------------------------------------------------
// One per connector method the sync services use. They exist so no other file
// ever holds a connector object. They stay async so a "not configured" error
// surfaces as a rejected promise, as callers expect.

/** Verify the access token and return the identity behind it. */
async function validateToken() {
  return primaryClient().validateToken();
}

async function getCampaigns() {
  return fromEveryAccount((client) => client.getCampaigns());
}

async function getAdsets(options) {
  return fromEveryAccount((client) => client.getAdsets(options));
}

async function getAds(options) {
  return fromEveryAccount((client) => client.getAds(options));
}

async function getCreatives() {
  return fromEveryAccount((client) => client.getCreatives());
}

/** @param {{from:string, to:string, level?:string}} query — dates are YYYY-MM-DD. */
async function getInsights(query) {
  return fromEveryAccount((client) => client.getInsights(query));
}

/** [{ id, name, currency, status }] — each configured ad account's own details. */
async function getAdAccountInfo() {
  const out = [];
  for (const { accountId, client } of getClients()) {
    const raw = await client.client.get(`/act_${accountId}`, { fields: 'name,currency,account_status' });
    out.push({ id: accountId, name: raw.name || null, currency: raw.currency || null, status: raw.account_status ?? null });
  }
  return out;
}

/** @param {{sinceMs?: number}} [options] only leads submitted after this time */
async function getLeads(formId, options) {
  return primaryClient().getLeads(formId, options);
}

async function getLeadForms(pageId) {
  return primaryClient().getLeadForms(pageId);
}

async function getLeadForm(formId) {
  return primaryClient().getLeadForm(formId);
}

module.exports = {
  accountIds,
  isConfigured,
  isRateLimitError,
  validateToken,
  getCampaigns,
  getAdsets,
  getAds,
  getCreatives,
  getInsights,
  getAdAccountInfo,
  getLeads,
  getLeadForms,
  getLeadForm,
};
