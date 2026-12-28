const path = require('path');
const express = require('express');
const cors = require('cors');

const webhookRoutes = require('./routes/webhook');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const taskRoutes = require('./routes/tasks');
const analyticsRoutes = require('./routes/analytics');
const watiRoutes = require('./routes/wati');
const biginSyncRoutes = require('./routes/biginSync');
const callRoutes = require('./modules/calls/routes/calls'); // v2: call grading
const installmentRoutes = require('./modules/calls/routes/installments'); // v2: pending payments
const salesRoutes = require('./modules/calls/routes/sales'); // won deals, for sales by month and rep
const upsellRoutes = require('./modules/calls/routes/upsells'); // v2: upsold leads
const callWebhookRoutes = require('./modules/calls/routes/webhooks'); // v2: TeleCMI + Bigin deal webhooks
const contactWebhookRoutes = require('./modules/leads/routes/contactWebhook'); // Bigin contact create/edit
const webLeadRoutes = require('./modules/ads/routes/webLeads'); // v2: public landing-page lead ingest
const adsRoutes = require('./modules/ads/routes/ads'); // v2: admin ads reporting (Marketing + Ad Leads)
const agentRoutes = require('./modules/agent/routes/agent'); // v2: ask-the-data assistant
const vslRoutes = require('./modules/vsl/routes/vsl'); // v2: VSL watch time (second, read-only Mongo cluster)
const leadProfileRoutes = require('./modules/leads/routes/leadProfile'); // v2: one lead across every tab
const leadListRoutes = require('./modules/leads/routes/leadList'); // every lead, one row per phone
const dealRoutes = require('./modules/deals/routes/deals'); // create a deal in Bigin, edit its pitch

const app = express();

// Keep a copy of the raw request body so we can recover from senders
// that post malformed / concatenated JSON.
const keepRawBody = (req, res, buf) => {
  req.rawBody = buf.toString('utf8');
};

app.use(express.json({ verify: keepRawBody }));
app.use(express.urlencoded({ extended: true, verify: keepRawBody }));

// --- The one unauthenticated write surface ----------------------------------
// Mounted HERE on purpose, and the position is load-bearing in two ways:
//
//   * BEFORE `app.use(cors())` below — the ingest endpoint must not inherit the
//     dashboard's blanket `Access-Control-Allow-Origin: *`. It sets its own
//     allowlist from CORS_ORIGINS instead.
//   * BEFORE every authenticated router — so it can neither pick up JWT
//     protection it was never designed for, nor have its own openness leak
//     sideways onto a neighbouring route.
//
// The router itself is the boundary: POST is public (guarded by the
// LEAD_INGEST_TOKEN shared secret + a per-IP rate limit), GET is admin-only.
app.use('/api/leads/web', webLeadRoutes);

// Middleware
app.use(cors());

// Serve the built React frontend (run `npm run build` in ../frontend).
// In development, use the Vite dev server (npm run dev) which proxies to this API.
app.use(express.static(path.join(__dirname, '..', 'frontend', 'dist')));

// API routes
app.use('/webhook', webhookRoutes); // Zoho posts here (no auth)
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes); // admin-only
app.use('/api/tasks', taskRoutes); // auth + role-based filtering
app.use('/api/analytics', analyticsRoutes); // admin-only
app.use('/api/ads', adsRoutes); // admin-only (ad spend + lead PII: reps have no access)
app.use('/api/wati', watiRoutes);
app.use('/api/bigin/sync', biginSyncRoutes); // auth; the Sync Bigin button
app.use('/api/calls', callRoutes); // admin-only
app.use('/api/installments', installmentRoutes); // auth + role-based filtering (reps see their own)
app.use('/api/sales', salesRoutes); // auth + role-based filtering (reps see their own)
app.use('/api/upsells', upsellRoutes); // auth + role-based filtering (reps see their own)
app.use('/api/vsl', vslRoutes); // auth + role-based filtering (reps see their own)
// Auth; reps only for leads they own a Task/Deal/Call on. Deliberately NOT under
// /api/leads/ — that prefix belongs to the unauthenticated ingest mounted above cors.
app.use('/api/lead-profile', leadProfileRoutes);
app.use('/api/leads-list', leadListRoutes); // auth + role-based filtering (reps: own + unassigned)
app.use('/api/deals', dealRoutes); // auth; reps: own leads/deals, admins: any
app.use('/webhook', callWebhookRoutes); // /webhook/call (TeleCMI), /webhook/deal (Bigin)
app.use('/webhook', contactWebhookRoutes); // /webhook/contact (Bigin) — the Funnel's MQL list
// Auth only, no admin gate: reps may ask about their own book. Access control is
// per TOOL inside the module, not per route — see modules/agent/services/tools.js.
app.use('/api/agent', agentRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Handle JSON parse errors gracefully instead of crashing.
// Some webhook senders post NDJSON (one JSON object per line) or otherwise
// malformed bodies; we try to recover the payload from the raw body.
app.use((err, req, res, next) => {
  const isParseError =
    err.type === 'entity.parse.failed' || err instanceof SyntaxError;

  if (isParseError && req.rawBody !== undefined) {
    const recovered = tryRecoverJson(req.rawBody);
    if (recovered !== undefined) {
      req.body = recovered;
      return next();
    }

    console.warn('Received a body that could not be parsed as JSON:');
    console.warn(req.rawBody);
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON payload',
    });
  }

  return next(err);
});

// Re-run the webhook routes after a successful recovery. Every webhook router must
// be re-mounted here — otherwise a recovered TeleCMI/Bigin body would fall through
// to the task router and be silently dropped (it matches no route there).
app.use('/webhook', webhookRoutes);
app.use('/webhook', callWebhookRoutes);
app.use('/webhook', contactWebhookRoutes);

/**
 * Attempt to parse a raw body that failed strict JSON parsing.
 * Handles NDJSON (multiple JSON objects separated by newlines) and
 * trailing-newline / whitespace noise.
 */
function tryRecoverJson(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Straight parse (in case the failure was elsewhere).
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    // fall through
  }

  // NDJSON: one JSON object per line -> return an array of objects.
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1) {
    const objects = [];
    for (const line of lines) {
      try {
        objects.push(JSON.parse(line));
      } catch (_) {
        return undefined; // give up if any line is not valid JSON
      }
    }
    return objects.length === 1 ? objects[0] : objects;
  }

  return undefined;
}

module.exports = app;
