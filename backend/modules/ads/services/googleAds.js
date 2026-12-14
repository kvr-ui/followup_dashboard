// Google Ads spend for the Budget & Spend tab: what is running with its daily
// budget, and spend per month. Read LIVE from the Google Ads API (GAQL over
// REST) and cached briefly — there is no Google mirror in the database.
//
// Access is managed per Google Cloud project (developer tokens were retired in
// Sep 2026), so a call needs only an OAuth access token for a user who can see
// the account. The OAuth client must belong to the Cloud project that has the
// Google Ads API enabled. A developer token is still sent if one is set.
//
// Env:
//   GOOGLE_ADS_CUSTOMER_ID        the ad account, e.g. 670-172-5237 (dashes ok)
//   GOOGLE_ADS_REFRESH_TOKEN      from `node scripts/googleAdsConnect.js`
//   GOOGLE_ADS_CLIENT_ID/_SECRET  OAuth client (falls back to GOOGLE_CLIENT_ID/_SECRET)
//   GOOGLE_ADS_LOGIN_CUSTOMER_ID  optional manager account id
//   GOOGLE_ADS_DEVELOPER_TOKEN    optional, legacy
//   GOOGLE_ADS_API_VERSION        optional, default v26
//
// UNITS match the Meta side: budgets in PAISE, spend in RUPEES. Google gives
// both in micros (1 rupee = 1,000,000 micros), so paise = micros / 10,000.

const { OAuth2Client } = require('google-auth-library');
const { istDayKey } = require('../../../utils/dates');

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 10 * 60 * 1000;
const API_HOST = 'https://googleads.googleapis.com';

const digits = (v) => String(v || '').replace(/\D/g, '');
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const microsToRupees = (m) => money((Number(m) || 0) / 1e6);
const microsToPaise = (m) => Math.round((Number(m) || 0) / 1e4);

function config() {
  return {
    customerId: digits(process.env.GOOGLE_ADS_CUSTOMER_ID),
    loginCustomerId: digits(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID),
    refreshToken: (process.env.GOOGLE_ADS_REFRESH_TOKEN || '').trim(),
    clientId: (process.env.GOOGLE_ADS_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_ADS_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    developerToken: (process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '').trim(),
    version: (process.env.GOOGLE_ADS_API_VERSION || 'v26').trim(),
  };
}

/** Names of the settings still missing; empty when Google Ads can be called. */
function missingConfig() {
  const c = config();
  const missing = [];
  if (!c.customerId) missing.push('GOOGLE_ADS_CUSTOMER_ID');
  if (!c.refreshToken) missing.push('GOOGLE_ADS_REFRESH_TOKEN');
  if (!c.clientId) missing.push('GOOGLE_ADS_CLIENT_ID');
  if (!c.clientSecret) missing.push('GOOGLE_ADS_CLIENT_SECRET');
  return missing;
}

const isConfigured = () => missingConfig().length === 0;

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

let oauth = null;
let oauthKey = '';

async function accessToken() {
  const c = config();
  const key = `${c.clientId}|${c.refreshToken}`;
  if (!oauth || oauthKey !== key) {
    oauth = new OAuth2Client(c.clientId, c.clientSecret);
    oauth.setCredentials({ refresh_token: c.refreshToken });
    oauthKey = key;
  }
  try {
    const { token } = await oauth.getAccessToken();
    if (!token) throw new Error('no access token returned');
    return token;
  } catch (err) {
    const reason = (err.response && err.response.data && err.response.data.error) || err.message;
    if (/invalid_grant/i.test(String(reason))) {
      throw new GoogleAdsError(
        'The Google Ads sign-in has expired or was revoked. Run `node scripts/googleAdsConnect.js` again.'
      );
    }
    throw new GoogleAdsError(`Could not sign in to Google: ${reason}`);
  }
}

class GoogleAdsError extends Error {}

/** The most useful line of a Google Ads API error body. Pure — exported for tests. */
function describeApiError(status, body) {
  const e = body && body.error;
  if (!e) return `Google Ads API answered ${status}`;
  const details = Array.isArray(e.details) ? e.details : [];
  for (const d of details) {
    const first = d && Array.isArray(d.errors) && d.errors[0];
    if (first) {
      const code = first.errorCode ? Object.values(first.errorCode)[0] : null;
      if (code === 'DEVELOPER_TOKEN_NOT_APPROVED' || code === 'DEVELOPER_TOKEN_PROHIBITED') {
        return 'Google Ads API access is still at Test level — wait for the Explorer upgrade in Google Cloud Console.';
      }
      if (code === 'USER_PERMISSION_DENIED') {
        return 'The signed-in Google user cannot see this Google Ads account (check GOOGLE_ADS_CUSTOMER_ID / LOGIN_CUSTOMER_ID).';
      }
      return `${first.message || e.message}${code ? ` (${code})` : ''}`;
    }
  }
  if (e.status === 'PERMISSION_DENIED' && /not been used|disabled/i.test(e.message || '')) {
    return 'The Google Ads API is not enabled in the OAuth client\'s Google Cloud project.';
  }
  return e.message || `Google Ads API answered ${status}`;
}

/** Run one GAQL query, following pages. Returns the result rows. */
async function search(query) {
  const c = config();
  const token = await accessToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (c.loginCustomerId) headers['login-customer-id'] = c.loginCustomerId;
  if (c.developerToken) headers['developer-token'] = c.developerToken;
  const url = `${API_HOST}/${c.version}/customers/${c.customerId}/googleAds:search`;

  const rows = [];
  let pageToken;
  for (let page = 0; page < 50; page++) {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = null;
    }
    if (!res.ok) throw new GoogleAdsError(describeApiError(res.status, body));
    if (body && Array.isArray(body.results)) rows.push(...body.results);
    pageToken = body && body.nextPageToken;
    if (!pageToken) break;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Shaping (pure — exported for tests)
// ---------------------------------------------------------------------------

// A campaign is spending when Google's own summary says it can serve.
const DELIVERING = new Set(['ELIGIBLE', 'LIMITED', 'LEARNING']);

/** 'SEARCH' → 'Search', 'PERFORMANCE_MAX' → 'Performance max'. */
function prettyEnum(v) {
  if (!v) return null;
  const s = String(v).replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Enabled campaigns + their daily cost rows → the running list, same shape as
 * the Meta one. Biggest daily budget first.
 */
function shapeRunning(campaignRows, costRows, { weekFrom, monthFrom }) {
  const spend = new Map();
  for (const r of costRows) {
    const id = String(r.campaign && r.campaign.id);
    const day = r.segments && r.segments.date;
    const cost = Number(r.metrics && r.metrics.costMicros) || 0;
    if (!spend.has(id)) spend.set(id, { week: 0, month: 0 });
    const e = spend.get(id);
    if (day >= weekFrom) e.week += cost;
    if (day >= monthFrom) e.month += cost;
  }

  const rows = campaignRows
    .map((r) => {
      const c = r.campaign || {};
      const b = r.campaignBudget || {};
      const id = String(c.id);
      const s = spend.get(id) || { week: 0, month: 0 };
      const daily = !b.period || b.period === 'DAILY';
      return {
        campaignId: id,
        name: c.name || `Campaign ${id}`,
        channel: prettyEnum(c.advertisingChannelType),
        status: c.primaryStatus || null,
        statusReasons: Array.isArray(c.primaryStatusReasons) ? c.primaryStatusReasons : [],
        delivering: DELIVERING.has(c.primaryStatus),
        dailyBudget: daily && b.amountMicros != null ? microsToPaise(b.amountMicros) : null,
        lifetimeBudget: b.totalAmountMicros != null ? microsToPaise(b.totalAmountMicros) : null,
        sharedBudget: b.explicitlyShared === true,
        spendLast7Days: microsToRupees(s.week),
        spendThisMonth: microsToRupees(s.month),
      };
    })
    .sort((a, b) => (b.dailyBudget || 0) - (a.dailyBudget || 0) || a.name.localeCompare(b.name));

  // A shared budget is one pot for several campaigns: count it once.
  const budgetKey = new Map(
    campaignRows.map((r) => [
      String(r.campaign && r.campaign.id),
      (r.campaignBudget && r.campaignBudget.resourceName) || `campaign:${r.campaign && r.campaign.id}`,
    ])
  );
  const seenBudgets = new Set();
  let dailyTotal = 0;
  for (const row of rows) {
    const key = budgetKey.get(row.campaignId);
    if (!row.delivering || row.dailyBudget == null || seenBudgets.has(key)) continue;
    seenBudgets.add(key);
    dailyTotal += row.dailyBudget;
  }

  return {
    campaigns: rows,
    totals: {
      count: rows.length,
      delivering: rows.filter((r) => r.delivering).length,
      dailyBudget: dailyTotal,
      spendLast7Days: money(rows.reduce((s, r) => s + r.spendLast7Days, 0)),
      spendThisMonth: money(rows.reduce((s, r) => s + r.spendThisMonth, 0)),
    },
  };
}

/** Account cost rows segmented by month → { 'YYYY-MM': rupees } for the asked months. */
function foldMonths(rows, months) {
  const out = Object.fromEntries(months.map((m) => [m, 0]));
  for (const r of rows) {
    const m = String((r.segments && r.segments.month) || '').slice(0, 7);
    if (m in out) out[m] += Number(r.metrics && r.metrics.costMicros) || 0;
  }
  for (const m of months) out[m] = microsToRupees(out[m]);
  return out;
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

function shiftMonth(month, back) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7);
}

const cache = new Map(); // months -> { at, data }

/**
 * Everything the Budget & Spend tab shows for Google. Never throws: a missing
 * setting or a failed call comes back as { configured, error } so the Meta
 * half of the page still loads.
 */
async function overview(months = 6, now = new Date()) {
  const n = Math.min(Math.max(Math.trunc(Number(months) || 6), 1), 24);
  const missing = missingConfig();
  if (missing.length) return { configured: false, missing };

  const hit = cache.get(n);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  const today = istDayKey(now);
  const weekFrom = istDayKey(new Date(now.getTime() - 6 * DAY_MS));
  const monthFrom = `${today.slice(0, 7)}-01`;
  const spendFrom = weekFrom < monthFrom ? weekFrom : monthFrom;
  const thisMonth = today.slice(0, 7);
  const list = Array.from({ length: n }, (_, i) => shiftMonth(thisMonth, i));
  const from = `${list[list.length - 1]}-01`;

  try {
    const [acct, campaigns, costs, monthly] = await Promise.all([
      search('SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1'),
      search(
        "SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.primary_status, campaign.primary_status_reasons, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.total_amount_micros, campaign_budget.period, campaign_budget.explicitly_shared FROM campaign WHERE campaign.status = 'ENABLED'"
      ),
      search(
        `SELECT campaign.id, segments.date, metrics.cost_micros FROM campaign WHERE segments.date BETWEEN '${spendFrom}' AND '${today}' AND metrics.cost_micros > 0`
      ),
      search(`SELECT segments.month, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '${from}' AND '${today}'`),
    ]);

    const customer = (acct[0] && acct[0].customer) || {};
    const c = config();
    const data = {
      configured: true,
      asOf: today,
      account: {
        id: c.customerId,
        name: customer.descriptiveName || `Google Ads ${c.customerId}`,
        currency: customer.currencyCode || null,
        timeZone: customer.timeZone || null,
      },
      running: shapeRunning(campaigns, costs, { weekFrom, monthFrom }),
      monthly: foldMonths(monthly, list),
      units: { dailyBudget: 'paise', lifetimeBudget: 'paise', spend: 'rupees' },
    };
    cache.set(n, { at: Date.now(), data });
    return data;
  } catch (err) {
    if (!(err instanceof GoogleAdsError)) console.error('[google-ads] overview failed:', err);
    return {
      configured: true,
      error: err instanceof GoogleAdsError ? err.message : 'Google Ads could not be reached. Try again shortly.',
    };
  }
}

function resetCache() {
  cache.clear();
  oauth = null;
  oauthKey = '';
}

module.exports = {
  overview,
  isConfigured,
  missingConfig,
  search,
  describeApiError,
  shapeRunning,
  foldMonths,
  prettyEnum,
  microsToPaise,
  microsToRupees,
  resetCache,
  GoogleAdsError,
};
