// FOCAS CRM (wacrm) client: our own WhatsApp CRM's public API, /api/v1.
// Requires WACRM_API_URL and WACRM_API_KEY. The key decides which CRM workspace,
// and so which WhatsApp number, is used. Scopes: messages:send, messages:read,
// contacts:read, conversations:read.
//
// Same results as services/wati.js, so services/whatsapp.js can swap them.

const { normalizeNumber } = require('./wati');

const API_URL = (process.env.WACRM_API_URL || '').replace(/\/+$/, '');
const API_KEY = process.env.WACRM_API_KEY;
const TIMEOUT_MS = 20000;

// The CRM allows 120 requests a minute per key. The chat sync reads at most 80,
// which leaves room for template sends made with the same key.
const READ_GAP_MS = Number(process.env.WACRM_READ_GAP_MS || 750);
const PAGE_SIZE = 100;

function isConfigured() {
  return Boolean(API_URL && API_KEY);
}

async function request(path, options = {}) {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    ...options,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${API_KEY}`, ...(options.headers || {}) },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    const err = new Error((json && json.error && json.error.message) || `FOCAS CRM error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

// The dashboard's composer knows a template's values only by one name each. A
// WhatsApp variable is digits or snake_case, so a colon cannot clash with one.
function paramName(v) {
  if (v.in === 'body') return v.name;
  if (v.in === 'header') return `header:${v.name}`;
  if (v.in === 'header_media') return `header:${v.format} link`;
  return `button ${v.index + 1}:${v.text}`;
}

async function listTemplates() {
  const { data } = await request('/templates');
  return data;
}

async function getTemplates() {
  if (!isConfigured()) return { ok: false, skipped: true, templates: [] };
  try {
    const templates = (await listTemplates()).map((t) => ({
      name: t.name,
      category: t.category,
      language: t.language,
      params: t.variables.map(paramName),
    }));
    return { ok: true, templates };
  } catch (err) {
    return { ok: false, error: err.message, templates: [] };
  }
}

/** [{name, value}] from the composer -> the CRM's `template.params`. */
function toParams(variables, parameters) {
  const values = new Map(parameters.filter((p) => p && p.name).map((p) => [p.name, p.value]));
  const params = {};
  for (const v of variables) {
    const value = String(values.get(paramName(v)) ?? '').trim();
    if (!value) throw new Error(`Fill in "${paramName(v)}"`);
    if (v.in === 'body') (params.body ||= {})[v.name] = value;
    else if (v.in === 'header') params.headerText = value;
    else if (v.in === 'header_media') params.headerMediaUrl = value;
    else (params.buttonParams ||= {})[v.index] = value;
  }
  return params;
}

// Send a template message. parameters = [{ name, value }].
async function sendTemplate(number, templateName, parameters = [], { language } = {}) {
  if (!isConfigured()) return { ok: false, skipped: true };
  const num = normalizeNumber(number);
  if (!num) return { ok: false, error: 'No valid phone number' };

  let body;
  try {
    // The CRM finds a template by name AND language, and says what it needs.
    const template = (await listTemplates()).find(
      (t) => t.name === templateName && (!language || t.language === language)
    );
    if (!template) return { ok: false, error: `Template "${templateName}" is not approved in FOCAS CRM` };
    body = {
      to: `+${num}`,
      type: 'template',
      template: {
        name: template.name,
        language: template.language,
        params: toParams(template.variables, parameters),
      },
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }

  try {
    const json = await request('/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { ok: true, number: num, raw: json };
  } catch (err) {
    // No status means no answer: the message may have gone out.
    return {
      ok: false,
      error: err.status ? err.message : 'FOCAS CRM did not answer. Check the chat before sending again.',
    };
  }
}

let nextReadAt = 0;

/** A GET that keeps the sync's share of the rate limit. */
async function pacedGet(path) {
  const now = Date.now();
  const at = Math.max(now, nextReadAt);
  nextReadAt = at + READ_GAP_MS;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
  return request(path);
}

/**
 * A lead's chat in the CRM: its messages back to `since`, and its chatbot runs.
 * Both are empty when the CRM doesn't know the number. Throws on an HTTP error, so the sync can tell a rate
 * limit from an empty chat.
 */
async function getChat(number, { since, maxPages = 5 } = {}) {
  const num = normalizeNumber(number);
  const messages = [];
  const runs = [];
  if (!num) return { messages, runs };
  // The search is fuzzy, so the number is compared again here. A contact may
  // have been saved without the country code.
  const local = num.slice(-10);
  const { data: found } = await pacedGet(`/contacts?search=${local}&limit=${PAGE_SIZE}`);
  const contacts = found.filter((c) => [num, local].includes(String(c.phone || '').replace(/\D/g, '')));

  for (const contact of contacts) {
    const { data: conversations } = await pacedGet(`/conversations?contact_id=${encodeURIComponent(contact.id)}`);
    for (const conversation of conversations) {
      const path = `/conversations/${encodeURIComponent(conversation.id)}`;
      runs.push(...(await pacedGet(`${path}/chatbot-runs`)).data);
      let cursor = null;
      for (let page = 1; page <= maxPages; page += 1) {
        const { data, meta } = await pacedGet(
          `${path}/messages?limit=${PAGE_SIZE}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
        );
        messages.push(...data);
        cursor = meta && meta.next_cursor;
        const oldest = data[data.length - 1];
        if (!cursor || !oldest || (since && new Date(oldest.created_at).getTime() < since)) break;
      }
    }
  }
  return { messages, runs };
}

module.exports = { isConfigured, getTemplates, sendTemplate, getChat };
