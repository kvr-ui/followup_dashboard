// Zoho CRM write-back client.
// Requires OAuth credentials in the environment to actually reach Zoho:
//   ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN
//   ZOHO_ACCOUNTS_URL (e.g. https://accounts.zoho.in)   — data-centre specific
//   ZOHO_API_URL      (e.g. https://www.zohoapis.in)    — data-centre specific
//   ZOHO_MODULE       (defaults to "Tasks")
// If unconfigured, every call resolves to { ok: false, skipped: true } so the
// dashboard keeps working with local-only updates.

const {
  ZOHO_CLIENT_ID,
  ZOHO_CLIENT_SECRET,
  ZOHO_REFRESH_TOKEN,
  ZOHO_REGION = 'com',
  ZOHO_PRODUCT = 'crm', // 'crm' or 'bigin'
  ZOHO_MODULE = 'Tasks',
} = process.env;

// Bigin and CRM expose the same-shaped record API under different base paths.
const API_BASE =
  String(ZOHO_PRODUCT).toLowerCase() === 'bigin' ? '/bigin/v1' : '/crm/v2';

// Map a Zoho data-centre region to its accounts + API hosts.
// Explicit ZOHO_ACCOUNTS_URL / ZOHO_API_URL override the region if set.
const REGION_DOMAINS = {
  com: { accounts: 'accounts.zoho.com', api: 'www.zohoapis.com' },
  in: { accounts: 'accounts.zoho.in', api: 'www.zohoapis.in' },
  eu: { accounts: 'accounts.zoho.eu', api: 'www.zohoapis.eu' },
  au: { accounts: 'accounts.zoho.com.au', api: 'www.zohoapis.com.au' },
  jp: { accounts: 'accounts.zoho.jp', api: 'www.zohoapis.jp' },
  ca: { accounts: 'accounts.zohocloud.ca', api: 'www.zohoapis.ca' },
};

const region = REGION_DOMAINS[String(ZOHO_REGION).toLowerCase()] || REGION_DOMAINS.com;
const ZOHO_ACCOUNTS_URL = process.env.ZOHO_ACCOUNTS_URL || `https://${region.accounts}`;
const ZOHO_API_URL = process.env.ZOHO_API_URL || `https://${region.api}`;

function isConfigured() {
  return Boolean(ZOHO_CLIENT_ID && ZOHO_CLIENT_SECRET && ZOHO_REFRESH_TOKEN);
}

// Cache the access token in memory until shortly before it expires.
// A single in-flight refresh is shared by concurrent callers so we never
// hammer Zoho's OAuth endpoint (which triggers "Access Denied" rate blocks).
let cachedToken = null;
let tokenExpiresAt = 0;
let refreshInFlight = null;

async function getAccessToken() {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const params = new URLSearchParams({
      refresh_token: ZOHO_REFRESH_TOKEN,
      client_id: ZOHO_CLIENT_ID,
      client_secret: ZOHO_CLIENT_SECRET,
      grant_type: 'refresh_token',
    });

    const res = await fetch(`${ZOHO_ACCOUNTS_URL}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('Zoho auth blocked (non-JSON response — likely rate-limited)');
    }
    if (!json.access_token) {
      throw new Error(json.error || 'Failed to obtain Zoho access token');
    }

    cachedToken = json.access_token;
    // Zoho tokens last ~1h; refresh a minute early.
    tokenExpiresAt = Date.now() + ((json.expires_in || 3600) - 60) * 1000;
    return cachedToken;
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

// Throttle ALL Zoho calls through a single serial queue with minimum spacing,
// so bursts of webhooks never hammer Zoho (which triggers "Access Denied").
const MIN_SPACING_MS = 350;
let zohoQueue = Promise.resolve();
let lastCallAt = 0;

function reserveSlot() {
  zohoQueue = zohoQueue.then(async () => {
    const wait = MIN_SPACING_MS - (Date.now() - lastCallAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  return zohoQueue;
}

// A read that hangs is given up on. Writes are not: cutting one off would leave us not
// knowing whether Bigin had accepted it.
const READ_TIMEOUT_MS = 30 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function zohoFetch(path, options = {}, attempt = 0) {
  await reserveSlot();

  const token = await getAccessToken();
  const reading = !options.method || options.method === 'GET';
  const res = await fetch(`${ZOHO_API_URL}${API_BASE}${path}`, {
    ...(reading ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : {}),
    ...options,
    headers: {
      Authorization: `Zoho-oauthtoken ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    // Non-JSON = Zoho's HTML "Access Denied"/rate-limit page. Back off and retry.
    if (attempt < 3) {
      await sleep(1500 * (attempt + 1));
      return zohoFetch(path, options, attempt + 1);
    }
    throw new Error(`Zoho unavailable (${res.status}) — rate-limited. Try again shortly.`);
  }

  if (!res.ok) {
    const throttled = res.status === 429 || json.code === 'TOO_MANY_REQUESTS';
    if (throttled && attempt < 3) {
      await sleep(1500 * (attempt + 1));
      return zohoFetch(path, options, attempt + 1);
    }
    throw new Error(zohoErrorMessage(json) || `Zoho API error (${res.status})`);
  }
  return json;
}

// A record write that Bigin rejects answers with no top-level `message`: the
// reason sits per record in `data[0]`, with the offending field in
// `details.api_name` ("INVALID_DATA — Stage"). Without this a bad picklist value
// would surface as a bare "Zoho API error (400)".
function zohoErrorMessage(json) {
  if (!json) return null;
  if (json.message) return json.message;
  const row = Array.isArray(json.data) ? json.data[0] : null;
  if (!row) return null;
  const field = row.details && row.details.api_name;
  return [row.message || row.code, field].filter(Boolean).join(' — ') || null;
}

async function updateTaskStatus(zohoId, status) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    await zohoFetch(`/${ZOHO_MODULE}`, {
      method: 'PUT',
      body: JSON.stringify({ data: [{ id: zohoId, Status: status }] }),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Fetch a full task record (used to backfill fields the webhook omits, e.g. Subject).
async function getTaskRecord(id) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(`/${ZOHO_MODULE}/${id}`);
    const rec = json?.data?.[0];
    if (!rec) return { ok: false, error: 'Task not found' };
    return { ok: true, record: rec };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Look up a contact (Bigin Who_Id) to get its phone/email.
async function getContact(id) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(`/Contacts/${id}`);
    const rec = json?.data?.[0];
    if (!rec) return { ok: false, error: 'Contact not found' };
    return {
      ok: true,
      name: rec.Full_Name || null,
      phone: rec.Phone || rec.Mobile || null,
      email: rec.Email || rec.Secondary_Email || null,
      // Where this person came from. Both are CUSTOM fields on the Bigin contact,
      // and both are free text — `Lead_Source1` is the channel a rep typed, and
      // LeadChain's `Social_Lead_ID` is Meta's own lead id when the lead arrived
      // through an instant form. Returned raw; the callers normalise (see
      // modules/ads/services/leadSourceName.js) so this client stays a transport.
      leadSource: rec.Lead_Source1 || null,
      socialLeadId: rec.leadchain2__Social_Lead_ID || null,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function addNote(zohoId, title, content) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(`/${ZOHO_MODULE}/${zohoId}/Notes`, {
      method: 'POST',
      body: JSON.stringify({
        data: [{ Note_Title: title || 'Note', Note_Content: content }],
      }),
    });
    const noteId = json?.data?.[0]?.details?.id || null;
    return { ok: true, noteId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Run a COQL SELECT and return the rows.
//
// COQL is the only way to ask Bigin a real question ("won deals over 50k closed
// this month") in one round trip instead of paginating a module and filtering
// here. It is a POST because the query travels in the body, but it is strictly a
// read — Zoho exposes no write verb on this endpoint.
//
// Callers are responsible for the query text; the ask-the-data agent's tool layer
// (modules/agent/services/tools.js) is what refuses anything that is not a SELECT.
// A 204 means the query was valid and matched nothing, which is a result, not an
// error — hence the empty-array normalisation.
async function coql(query) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch('/coql', {
      method: 'POST',
      body: JSON.stringify({ select_query: query }),
    });
    return { ok: true, rows: json?.data || [], info: json?.info || null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Generic authenticated GET against the Bigin/CRM API (throttled + retried).
async function apiGet(path) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(path, { method: 'GET' });
    return { ok: true, json };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Insert (POST) or update (PUT) ONE record in a module and return its id.
//
// Bigin answers a record write per record: the HTTP status can be 2xx while
// `data[0].code` says INVALID_DATA, so success is read from the row, not the
// status. `record` is sent exactly as given — callers own the field names.
async function writeRecord(module, method, record) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(`/${module}`, {
      method,
      body: JSON.stringify({ data: [record] }),
    });
    const row = json && Array.isArray(json.data) ? json.data[0] : null;
    if (!row || row.code !== 'SUCCESS') {
      return { ok: false, error: zohoErrorMessage(json) || 'Bigin did not accept the record' };
    }
    return { ok: true, id: String((row.details && row.details.id) || record.id || '') };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

const createRecord = (module, record) => writeRecord(module, 'POST', record);

// Delete ONE record. Used only by the opt-in round-trip check in
// modules/deals/scripts/checkDealSetup.js, to remove the test deal it created.
async function deleteRecord(module, id) {
  if (!isConfigured()) return { ok: false, skipped: true };
  try {
    const json = await zohoFetch(`/${module}?ids=${encodeURIComponent(String(id))}`, { method: 'DELETE' });
    const row = json && Array.isArray(json.data) ? json.data[0] : null;
    if (!row || row.code !== 'SUCCESS') return { ok: false, error: zohoErrorMessage(json) || 'not deleted' };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
const updateRecord = (module, id, fields) => writeRecord(module, 'PUT', { ...fields, id: String(id) });

module.exports = {
  isConfigured,
  createRecord,
  updateRecord,
  deleteRecord,
  // Exposed so the PhoneBridge client can authenticate recording downloads with the
  // same cached, single-flight token — a second refresh path would race this one and
  // trip Zoho's "Access Denied" rate block.
  getAccessToken,
  updateTaskStatus,
  addNote,
  getContact,
  getTaskRecord,
  apiGet,
  coql,
};
