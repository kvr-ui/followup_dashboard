# Followup Dashboard — API reference

<!-- GENERATED FILE. Edit frontend/src/apiDocs.js and run:
     node frontend/scripts/genApiDocs.mjs -->

Same origin as this dashboard. Locally the API listens on http://localhost:3000 (PORT), and the Vite dev server proxies to it — so relative paths like /api/tasks work from the browser either way.

The same reference is available inside the dashboard under the **API Docs** tab, where every
GET endpoint has a **Run** button that fires the real request with your session token.

## Authenticating

Everything except the webhooks and the public lead ingest needs a JWT.

```bash
TOKEN=$(curl -s http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"kavya","password":"…"}' | jq -r .token)

curl http://localhost:3000/api/tasks -H "Authorization: Bearer $TOKEN"
```

Tokens last 30 days. A `401` means expired or invalid — log in again.

Three access levels appear below, copied from the router that enforces each one:

| Level | Meaning |
| --- | --- |
| **No auth** | Callable without a token: inbound webhooks and the landing-page lead ingest. |
| **Any logged-in user** | Any valid token. The controller scopes a sales rep to their OWN rows — server-side, not hidden in the UI. |
| **Admin only** | `authenticate` + `requireAdmin` at the router. A rep gets `403`. |

## Endpoints

- [Authentication](#authentication)
  - `POST /api/auth/login` — Exchange username + password for a JWT.
  - `GET /api/auth/me` — Who the current token belongs to. Used to restore a session on page load.
- [Follow-ups](#follow-ups)
  - `GET /api/tasks` — Every follow-up, newest first, served from a warm cache. Admins get all; a rep gets their own.
  - `GET /api/tasks/:id` — One follow-up with its full history: notes, status changes, WhatsApp log, and the acquisition block.
  - `PATCH /api/tasks/:id/status` — Move a follow-up along. Writes locally, then pushes to Bigin/Zoho.
  - `POST /api/tasks/:id/notes` — Add a note. Mirrored into Zoho as a note on the contact when a zohoId exists.
  - `POST /api/tasks/:id/whatsapp` — Send a WhatsApp template to this lead's phone and log the send.
- [Leads](#leads)
  - `GET /api/leads-list` — One row per lead, filtered, sorted and paged server-side.
  - `GET /api/lead-profile/:phoneKey` — Everything about one lead: tasks, forms, deals, calls, VSL watch time, timeline.
- [Deals (create & pitch)](#deals-create-pitch)
  - `GET /api/deals/pitch-report` — The Pitches page: pitched deals rolled up per rep and per course, for a Pitched Date range.
  - `GET /api/deals/:zohoId/pitch-review` — The AI pitch review of one pitched deal: the completion flag, script adherence, lead temperature and the next-call plan with tips for the rep.
  - `POST /api/deals/:zohoId/pitch-review` — Review the pitch now. Re-runs the model only if calls, notes or the deal changed since the last review.
  - `GET /api/deals/form-options` — What the deal form offers: the pipeline, its stages and the Course Category options.
  - `POST /api/deals` — Create a deal in the Sale pipeline for one lead.
  - `PATCH /api/deals/:zohoId` — Edit the pitch on an existing deal. Send only the fields that change.
- [Ask (data assistant)](#ask-data-assistant)
  - `GET /api/agent/status` — Whether the assistant is configured, which model, and the tools this user may use.
  - `POST /api/agent/chat` — Ask a question. Returns the answer plus the tools it used to get there.
- [Calls](#calls)
  - `GET /api/calls` — Paged call list with filters.
  - `GET /api/calls/stats` — Headline counters: total, with recording, matched to a lead, graded, and per-agent volume.
  - `GET /api/calls/outcomes` — Won/lost totals and the loss-reason breakdown. Reads Deals, so it counts closed deals with no recorded call too.
  - `GET /api/calls/grades` — The Scorecard payload — AI call grades rolled up per rep, per criterion, per call type.
  - `GET /api/calls/journeys` — Closed leads with all their calls attached — a sale is a journey of several calls. Covers won AND lost.
  - `GET /api/calls/:id` — One call with its full transcript and grade breakdown.
  - `GET /api/calls/:id/recording` — Stream the recording as browser-playable audio/mpeg. Supports Range, so the player can seek.
  - `GET /api/calls/pipeline-health` — Is anything falling through the cracks? Read-only view of the audit the scheduler runs.
  - `GET /api/calls/usage` — What the AI pipeline has spent (Sarvam tokens, ElevenLabs audio) and what balance is left.
  - `POST /api/calls/sync` — Pull recent answered calls from TeleCMI now (incremental, idempotent on cmiuid).
- [Sales, Installments & Upsells](#sales-installments-upsells)
  - `GET /api/sales` — Every won deal (Closed with Sale) with its value, newest closing date first.
  - `GET /api/installments` — Won deals with a balance outstanding, longest-overdue first.
  - `GET /api/upsells` — Won deals with Up_Scale set, newest first, priced against the product baseline.
- [VSL watch time](#vsl-watch-time)
  - `GET /api/vsl/leads` — VSL leads in a date range with peak watch time, lead source and follow-up link.
  - `GET /api/vsl/status` — Whether the VSL cluster is wired up, and whether the watch map is warm.
- [Analytics](#analytics)
  - `GET /api/analytics` — Status / priority / due-date rollups and per-rep activity across all follow-ups.
- [Marketing / Ads](#marketing-ads)
  - `GET /api/ads/summary` — Spend, impressions, clicks, CTR, CPC, leads and CPL for a date range.
  - `GET /api/ads/campaigns` — One row per campaign that spent anything in the range, with its metadata.
  - `GET /api/ads/running-campaigns` — Every campaign ACTIVE on Meta now, across all ad accounts, with its daily budget and recent spend.
  - `GET /api/ads/monthly-spend` — Ad spend per month for each ad account (Meta’s own account totals), newest month first.
  - `GET /api/ads/google-spend` — Google Ads: enabled campaigns with their daily budget and spend, plus spend per month — read live from Google.
  - `GET /api/ads/insights` — The stored insight rows behind every number above — the "show me the receipts" endpoint.
  - `GET /api/ads/leads` — The Ad Leads tab: web-form and Meta lead-form submissions, with their attribution.
  - `GET /api/ads/sources` — The Sources tab: which lead source closed the deal, and the campaign behind it.
  - `GET /api/ads/reconciliation` — Does account-level spend agree with the sum of campaign-level spend?
  - `GET /api/ads/campaign-aliases` — The UTM → campaign alias table, plus the worklist it exists to shrink.
  - `POST /api/ads/campaign-aliases` — Create — or overwrite — one alias. Idempotent.
  - `PUT /api/ads/campaign-aliases/:key` — Change what an existing alias points at.
  - `DELETE /api/ads/campaign-aliases/:key` — Untriage a UTM string — put it back on the unresolved worklist.
  - `GET /api/ads/sync/history` — The sync audit trail, newest first — plus whether one is running right now.
  - `POST /api/ads/sync/now` — The Sync Meta button: fetch this month (and the last 7 days) from Meta, in seconds.
  - `GET /api/ads/sync/now` — Whether a sync is running, how the last one ended, and how old the figures are.
  - `POST /api/ads/sync` — Start a full Meta sync now. Answers 202 once the run has STARTED, not when it finishes.
- [Web lead ingest](#web-lead-ingest)
  - `POST /api/leads/web` — Capture a landing-page lead with the UTM tags from the click URL.
  - `GET /api/leads/web` — Stored web leads, newest first.
- [WhatsApp, users & health](#whatsapp-users-health)
  - `POST /api/bigin/sync` — The Sync Bigin button: bring in follow-ups, leads, deals and calls changed in Bigin, now.
  - `POST /api/bigin/sync/full` — Full Bigin sync: read every deal, lead and follow-up and 30 days of calls, and fix what differs.
  - `GET /api/bigin/sync` — Whether a Bigin sync is running, how the last one ended, and how old the data is.
  - `GET /api/wati/templates` — Approved WhatsApp templates of the provider in use (WHATSAPP_PROVIDER: WATI or the FOCAS CRM), for the composer in the task drawer.
  - `GET /api/users` — All dashboard users, oldest first. Password hashes are never returned.
  - `POST /api/users` — Create a sales or admin user.
  - `DELETE /api/users/:id` — Remove a user.
  - `GET /health` — Liveness probe. No auth, no database read.
- [Inbound webhooks](#inbound-webhooks)
  - `POST /webhook` — Zoho Flow posts a follow-up task here. Deduped by contact; a single object or an array both work.
  - `GET /webhook` — Raw stored task bodies, newest first. Predates /api/tasks; kept for debugging.
  - `POST /webhook/call` — TeleCMI posts a finished call here. The call is stored, then transcribed and graded in the background.
  - `POST /webhook/deal` — Bigin posts a deal create/update here — this is what makes a call journey won or lost.

---

## Authentication

Everything except the webhooks and the public lead ingest needs a JWT. Log in once, then send `Authorization: Bearer <token>` on every call. Tokens last 30 days; a 401 means expired, and the dashboard logs you out on it.

### `POST /api/auth/login`

**No auth.** Exchange username + password for a JWT.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `username` | string | Case-insensitive. |
| `password` | string | Required. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/auth/login' \
  -H 'Content-Type: application/json' \
  -d '{"username":"…","password":"…"}'
```

```js
const res = await fetch('/api/auth/login', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…",
  "user": {
    "id": "66f1a2b3c4d5e6f708192a3b",
    "name": "Kavya R",
    "username": "kavya",
    "role": "admin",
    "ownerEmail": null
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | username and password are required |
| `401` | Invalid credentials |

Served by `backend/controllers/authController.js`.

### `GET /api/auth/me`

**Any logged-in user.** Who the current token belongs to. Used to restore a session on page load.

**Request**

```bash
curl 'http://localhost:3000/api/auth/me' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/auth/me', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "user": {
    "id": "66f1…",
    "name": "Kavya R",
    "username": "kavya",
    "role": "admin",
    "ownerEmail": null
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `401` | Not authenticated / Invalid or expired token |

Served by `backend/controllers/authController.js`.

---

## Follow-ups

The Follow-ups tab. A sales user only ever receives tasks they own — the filtering happens on the server (taskController scopes by `Owner.email`), not in the UI.

### `GET /api/tasks`

**Any logged-in user.** Every follow-up, newest first, served from a warm cache. Admins get all; a rep gets their own.

> No query params — the whole list comes down and the dashboard filters it client-side (see frontend/src/taskStats.js). The tab re-polls this every 15s.

**Request**

```bash
curl 'http://localhost:3000/api/tasks' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/tasks', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 412,
  "data": [
    {
      "id": "contact_4876…",
      "zohoId": "4876000000123456",
      "receivedAt": "2026-08-11T06:12:44.101Z",
      "taskCategory": "Counseling call",
      "leadSource": "Facebook Ads",
      "body": {
        "Subject": "Follow up — CA Inter",
        "Status": "Not Started",
        "Priority": "High",
        "Due_Date": "2026-08-12",
        "Owner": {
          "name": "Veera",
          "email": "veera@focasedu.com"
        },
        "Who_Id": {
          "name": "Rahul S",
          "phone": "+919876543210"
        }
      }
    }
  ]
}
```

Served by `backend/controllers/taskController.js`.

### `GET /api/tasks/:id`

**Any logged-in user.** One follow-up with its full history: notes, status changes, WhatsApp log, and the acquisition block.

> `acquisition` says where the lead came from. Its `cost` sub-object is written ONLY for admins — a rep's response has no cost key at all, so ad spend is not inferable from a rep session.

**Path parameters**

| Name | Type | Description |
| --- | --- | --- |
| `:id` | string | The `id` from the list (dedupeKey). A zohoId or Mongo _id is accepted too. |

**Request**

```bash
curl 'http://localhost:3000/api/tasks/:id' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/tasks/:id', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "zohoSync": true,
  "data": {
    "id": "contact_4876…",
    "statusHistory": [
      {
        "status": "In Progress",
        "changedAt": "2026-08-10T09:00:00.000Z",
        "source": "dashboard"
      }
    ],
    "notes": [
      {
        "text": "Asked to call back Tuesday",
        "author": "veera",
        "createdAt": "2026-08-10T09:01:00.000Z",
        "syncedToZoho": true
      }
    ],
    "whatsappLog": [],
    "acquisition": {
      "source": "web",
      "utmCampaign": "ca-inter-aug",
      "campaign": {
        "id": "120210…",
        "name": "CA Inter — Aug"
      },
      "cost": {
        "perLead": 184.5,
        "units": "rupees"
      }
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `403` | Not your task |
| `404` | Task not found |

Served by `backend/controllers/taskController.js`.

### `PATCH /api/tasks/:id/status`

**Any logged-in user.** Move a follow-up along. Writes locally, then pushes to Bigin/Zoho.

> Returns the whole refreshed detail object, same shape as GET /api/tasks/:id.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `status` | string | e.g. 'Not Started', 'In Progress', 'Completed'. |

**Request**

```bash
curl -X PATCH 'http://localhost:3000/api/tasks/:id/status' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"status":"…"}'
```

```js
const res = await fetch('/api/tasks/:id/status', {
  method: 'PATCH',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": "…full task detail…",
  "zohoSync": {
    "ok": true
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | status is required |
| `403` | Not your task |

Served by `backend/controllers/taskController.js`.

### `POST /api/tasks/:id/notes`

**Any logged-in user.** Add a note. Mirrored into Zoho as a note on the contact when a zohoId exists.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `text` | string | Non-empty. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/tasks/:id/notes' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"text":"…"}'
```

```js
const res = await fetch('/api/tasks/:id/notes', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": "…full task detail…",
  "zohoSync": {
    "ok": true,
    "skipped": false
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Note text is required |

Served by `backend/controllers/taskController.js`.

### `POST /api/tasks/:id/whatsapp`

**Any logged-in user.** Send a WhatsApp template to this lead's phone and log the send.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `template` | string | Template name from GET /api/wati/templates. |
| `language` | string | Optional. The template's language, when its name exists in several (FOCAS CRM only). |
| `parameters` | array | Optional `[{ name, value }]` placeholders. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/tasks/:id/whatsapp' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"template":"…","language":"…","parameters":[]}'
```

```js
const res = await fetch('/api/tasks/:id/whatsapp', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": "…full task detail…"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | template is required / This lead has no phone number / the WhatsApp provider is not configured |
| `502` | The WhatsApp provider rejected the send — the attempt is still logged on the task |

Served by `backend/controllers/taskController.js`.

---

## Leads

Every person the dashboard knows about — anyone with a follow-up task, a web or Meta form fill, or a deal — one row per phone number. A rep gets their own leads plus the ones nobody owns yet.

### `GET /api/leads-list`

**Any logged-in user.** One row per lead, filtered, sorted and paged server-side.

> Calls never create a row; they only decide ownership. `facets` are counted over the caller's whole scope before any filter, so the dropdowns always offer every value.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `q` | string | Name, or 3+ digits of the phone. |
| `status` | string | won \| lost \| pipeline \| followup \| none |
| `source` | string | One of `facets.sources`. |
| `owner` | email | Admin only — ignored for a rep. |
| `unassigned` | 1 | Only leads with no task, deal or call owner. |
| `from / to` | YYYY-MM-DD | Created date window, IST days, both inclusive. |
| `pitched` | string | yes (any of the lead's deals is Pitched) \| no |
| `pitchedFrom / pitchedTo` | YYYY-MM-DD | Latest pitch date window, both inclusive; leads without a pitch date never match. |
| `course` | string | One of `facets.courses[].name` (matches any of the lead's deals), or `__none`. |
| `pitchResult` | string | AI pitch review result: `complete`, `partial`, `incomplete`, `unverified`, or `__none` (pitched, not reviewed yet). Counts in `facets.byPitchResult`. |
| `temperature` | string | AI lead temperature, closest to paying first: `hot`, `ready_to_close`, `warm`, `cold`, or `__none` (pitched, no temperature). Only open deals have one; leads whose pitched deals are all closed are under `__won` / `__lost`. Counts in `facets.byTemperature`. Each row carries `pitchReview: { result, temperature, score, dealOpen }` or null. |
| `sort` | string | lastActivity (default) \| created \| nextFollowUp \| name |
| `page` | number | Default 1. |
| `limit` | number | Default 50, capped at 200. |

**Request**

```bash
curl 'http://localhost:3000/api/leads-list?status=followup&sort=nextFollowUp&limit=20' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/leads-list?status=followup&sort=nextFollowUp&limit=20', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "total": 812,
  "page": 1,
  "limit": 20,
  "rows": [
    {
      "phoneKey": "9876543210",
      "name": "Rahul S",
      "phone": "+919876543210",
      "state": "followup",
      "ownerName": "Veera",
      "ownerEmail": "veera@focasedu.com",
      "source": "Meta form",
      "campaign": "CA Inter — Aug",
      "nextFollowUp": "2026-09-26",
      "pitched": true,
      "pitchedDate": "2026-09-20",
      "courses": [
        "Intermediate - Regular"
      ],
      "createdAt": "2026-08-11T06:12:44.101Z",
      "lastActivity": "2026-09-24T10:02:00.000Z",
      "unassigned": false,
      "counts": {
        "tasks": 1,
        "forms": 1,
        "deals": 1
      }
    }
  ],
  "facets": {
    "total": 812,
    "byState": {
      "won": 90,
      "lost": 140,
      "pipeline": 61,
      "followup": 402,
      "none": 119
    },
    "unassigned": 119,
    "byPitched": {
      "yes": 140,
      "no": 672
    },
    "courses": [
      {
        "name": "Final",
        "count": 22
      },
      {
        "name": "Intermediate - Regular",
        "count": 64
      }
    ],
    "noCourse": 726,
    "sources": [
      "Meta Ads",
      "Meta form",
      "Web form"
    ],
    "owners": [
      {
        "email": "veera@focasedu.com",
        "name": "Veera"
      }
    ]
  }
}
```

Served by `backend/modules/leads/services/leadList.js`.

### `GET /api/lead-profile/:phoneKey`

**Any logged-in user.** Everything about one lead: tasks, forms, deals, calls, VSL watch time, timeline.

> A rep may open a lead they own a task, deal or call on, or one nobody owns yet. Acquisition cost is included for admins only.

**Request**

```bash
curl 'http://localhost:3000/api/lead-profile/9876543210' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/lead-profile/9876543210', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "zohoSync": true,
  "data": "…header, latestTask, deals, calls, timeline…"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | phoneKey must be exactly 10 digits |
| `403` | Not your lead |
| `404` | No lead found for this phone number |
| `503` | A source failed, so the answer could not be trusted |

Served by `backend/modules/leads/services/leadProfile.js`.

---

## Deals (create & pitch)

Create a deal in Bigin's Sale pipeline from a lead's page, and record the pitch on it: the Pitched checkbox, the Pitched Date and the Course Category. Bigin is written FIRST; only after it accepts is the record read back into the dashboard's copy. Stages and Course Category options are read live from Bigin's metadata, and the three fields are found by their Bigin LABELS (pin with BIGIN_FIELD_PITCHED / _PITCHED_DATE / _COURSE_CATEGORY; the pipeline with BIGIN_DEAL_PIPELINE, default "Sale"). Reps: their own leads and deals only — an unassigned lead is NOT open for a deal. Admins: any lead; the deal goes to the lead's owner. Every write is logged as `[deals] created|pitch-updated` with who did it.

### `GET /api/deals/pitch-report`

**Any logged-in user.** The Pitches page: pitched deals rolled up per rep and per course, for a Pitched Date range.

> Admins see every rep (each dashboard rep gets a row, zero included; ownerless deals roll up as Unassigned). A rep sees only deals they own — `owner` is pinned to them whatever is sent. A deal ticked Pitched with no Pitched Date counts only when no range is set; otherwise it is reported in `totals.undatedOutsideRange`. `options` come from the range alone.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Pitched Date window, both inclusive. Omit both for all time. |
| `owner` | email | Admin only: one rep, or `__unassigned`. Ignored for a rep. |
| `course` | string | One Course Category, or `__none`. |

**Request**

```bash
curl 'http://localhost:3000/api/deals/pitch-report?from=2026-12-01&to=2026-12-31' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/deals/pitch-report?from=2026-12-01&to=2026-12-31', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "scope": "all",
  "range": {
    "from": "2026-12-01",
    "to": "2026-12-31"
  },
  "totals": {
    "pitches": 3,
    "leads": 3,
    "reps": 2,
    "won": 1,
    "lost": 1,
    "open": 1,
    "conversion": 33.3,
    "undated": 0,
    "undatedOutsideRange": 1
  },
  "byOwner": [
    {
      "ownerEmail": "veera@focasedu.com",
      "ownerName": "Veera",
      "pitches": 2,
      "leads": 2,
      "won": 1,
      "lost": 0,
      "open": 1,
      "conversion": 50,
      "courses": {
        "FS - 11": 2
      },
      "noCourse": 0,
      "lastPitchedDate": "2026-12-10"
    }
  ],
  "courses": [
    {
      "course": "FS - 11",
      "pitches": 2,
      "leads": 2,
      "won": 1,
      "share": 66.7,
      "conversion": 50
    }
  ],
  "courseNames": [
    "FS - 11"
  ],
  "options": {
    "owners": [
      {
        "value": "veera@focasedu.com",
        "label": "Veera"
      }
    ],
    "courses": [
      "FS - 11"
    ]
  },
  "rows": [
    {
      "zohoId": "1190292000001359392",
      "name": "Rahul S",
      "contactName": "Rahul S",
      "phoneKey": "9876543210",
      "ownerName": "Veera",
      "pitchedDate": "2026-12-10",
      "courseCategory": "FS - 11",
      "stage": "In Progress",
      "outcome": "open",
      "amount": 30000,
      "pitchCompletion": "partial",
      "scriptAdherence": 64,
      "leadTemperature": "warm"
    }
  ]
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | A date is not YYYY-MM-DD, or "from" is after "to" |

Served by `backend/modules/deals/services/pitchReport.js`.

### `GET /api/deals/:zohoId/pitch-review`

**Any logged-in user.** The AI pitch review of one pitched deal: the completion flag, script adherence, lead temperature and the next-call plan with tips for the rep.

> Built by a background worker (PITCH_REVIEW_ENABLED) for every OPEN deal marked Pitched, from the lead's call transcripts and the reps' Bigin call notes, judged against the script for the deal's product (picked from Course Category by pitchReview/playbook/products.json: F2F, Online Live, School Foundation); `product` / `productLabel` name it, and `courseTrack` is the student's level. Bigin is only read, never written. `pitchCompletion` (complete | partial | incomplete | unverified) and `scriptAdherence` (0-100) are computed by fixed rules from the stage coverage, not chosen by the model. `leadTemperature` (hot | ready_to_close | warm | cold) is judged from the lead's own words, never from the rep's mistakes. `review` is null until the first review. A closed deal keeps its last review, with `leadTemperature` null; `temperatureTrail` lists how the temperature moved, oldest first. Once `hot`, an open deal stays hot: later reviews update the rest. `review.history` holds the reviews it replaced, newest first (up to 20). Reps: their own deals only.

**Request**

```bash
curl 'http://localhost:3000/api/deals/:zohoId/pitch-review' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/deals/:zohoId/pitch-review', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "enabled": true,
  "pitched": true,
  "review": {
    "dealZohoId": "1190292000001386658",
    "status": "ready",
    "courseTrack": "foundation_school",
    "product": "foundation_school",
    "productLabel": "School Foundation (FS 10/11/12)",
    "pitchCompletion": "partial",
    "scriptAdherence": 58,
    "leadTemperature": "warm",
    "summary": "Father interested but wants offline; daughter not yet on the call.",
    "stages": [
      {
        "key": "discovery",
        "label": "Discovery (5 questions)",
        "status": "done",
        "evidence": "asked class, stream, who decides"
      }
    ],
    "nextCall": {
      "objective": "Daughter and father on one call; payment link sent during it",
      "opener": "…",
      "talkingPoints": [
        {
          "say": "…",
          "why": "…"
        }
      ],
      "closeAsk": "…",
      "fallbackOffer": "2 installments",
      "callbackRule": "…",
      "avoid": [
        "pass-rate figures"
      ],
      "repTips": [
        "Send the payment link during the call."
      ]
    },
    "evidence": {
      "callsConsidered": 7,
      "transcribedCalls": 2,
      "notesConsidered": 2
    },
    "reviewedAt": "2026-12-18T10:00:00.000Z",
    "history": [
      {
        "reviewedAt": "2026-12-16T10:00:00.000Z",
        "leadTemperature": "hot",
        "pitchCompletion": "partial",
        "scriptAdherence": 61,
        "summary": "…",
        "nextCall": {
          "objective": "…"
        }
      }
    ],
    "temperatureTrail": [
      {
        "temperature": "hot",
        "reason": "…",
        "since": "2026-12-16T10:00:00.000Z"
      },
      {
        "temperature": "warm",
        "reason": "…",
        "since": "2026-12-18T10:00:00.000Z"
      }
    ],
    "running": false
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid deal id |
| `403` | Not your deal |
| `404` | Deal not found |

Served by `backend/modules/deals/pitchReview/service.js`.

### `POST /api/deals/:zohoId/pitch-review`

**Any logged-in user.** Review the pitch now. Re-runs the model only if calls, notes or the deal changed since the last review.

> An admin may force a re-run of unchanged inputs, at most once every 10 minutes per deal. `outcome` is reviewed | unchanged | deferred (a transcript is still in progress) | insufficient_evidence | exhausted.

**Request**

```bash
curl -X POST 'http://localhost:3000/api/deals/:zohoId/pitch-review' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/deals/:zohoId/pitch-review', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "outcome": "reviewed",
  "review": {
    "pitchCompletion": "partial",
    "scriptAdherence": 58
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `409` | Not marked Pitched, or a review of this deal is already running |
| `502` | The model returned an unusable answer |
| `503` | Pitch reviews are turned off, the AI provider is not configured, or it is failing |

Served by `backend/modules/deals/pitchReview/service.js`.

### `GET /api/deals/form-options`

**Any logged-in user.** What the deal form offers: the pipeline, its stages and the Course Category options.

> Cached for 10 minutes. A non-empty `missing` means Bigin lacks a field or the pipeline, and every save will be refused until it is fixed in Bigin.

**Request**

```bash
curl 'http://localhost:3000/api/deals/form-options' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/deals/form-options', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "pipeline": "Sale",
  "stages": [
    "New",
    "Pitched",
    "Closed with Sale"
  ],
  "courseCategories": [
    "F2F - Intermediate",
    "F2F - Foundation",
    "FS - 10",
    "FS - 11",
    "FS - 12"
  ],
  "missing": []
}
```

**Errors**

| Status | Message |
| --- | --- |
| `503` | Bigin is not configured / its field metadata could not be read |

Served by `backend/modules/deals/routes/deals.js`.

### `POST /api/deals`

**Any logged-in user.** Create a deal in the Sale pipeline for one lead.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `phoneKey` | string | The lead — exactly 10 digits. Its Bigin contact becomes Contact_Name. |
| `dealName` | string | Required, ≤ 120 characters. |
| `stage` | string | Required — one of form-options `stages`, exact spelling. |
| `closingDate` | string | Optional YYYY-MM-DD. |
| `amount` | number | Optional, ≥ 0 (rupees). |
| `description` | string | Optional, ≤ 2000 characters. |
| `pitched` | boolean | Optional, default false. |
| `pitchedDate` | string | YYYY-MM-DD, not in the future. Required when pitched is true; dropped when false. |
| `courseCategory` | string | Optional — one of form-options `courseCategories`. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/deals' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"phoneKey":"…","dealName":"…","stage":"…","closingDate":"…","amount":0,"description":"…","pitched":"…","pitchedDate":"…","courseCategory":"…"}'
```

```js
const res = await fetch('/api/deals', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "zohoId": "1190292000001400001",
  "deal": "…the mirrored deal, or null if the read-back failed…"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | A field failed validation (the message names it) |
| `403` | You can only add deals to your own leads |
| `409` | The same deal was created moments ago, or a save for this lead is still running |
| `422` | No Bigin contact for this lead / the rep's email is not an active Bigin user |
| `500` | Bigin is missing a field or the Sale pipeline (the message names it) |
| `502` | Bigin rejected the deal (Bigin's reason and field are passed through) |
| `503` | Bigin not configured or unreachable |

Served by `backend/modules/deals/services/dealWrite.js`.

### `PATCH /api/deals/:zohoId`

**Any logged-in user.** Edit the pitch on an existing deal. Send only the fields that change.

> Only these three fields can be changed here; stage, amount etc. are edited in Bigin.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `pitched` | boolean | Optional. false also clears the Pitched Date. |
| `pitchedDate` | string | Optional YYYY-MM-DD, not in the future. Only on a pitched deal. |
| `courseCategory` | string \| null | Optional. null/"" clears it. The deal's current value is accepted even if Bigin retired it. |

**Request**

```bash
curl -X PATCH 'http://localhost:3000/api/deals/:zohoId' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"pitched":"…","pitchedDate":"…","courseCategory":"…"}'
```

```js
const res = await fetch('/api/deals/:zohoId', {
  method: 'PATCH',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "zohoId": "1190292000001400001",
  "deal": "…the mirrored deal…"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Nothing to update / invalid value / pitched without a date / a date without pitched |
| `403` | You can only edit your own deals |
| `404` | Deal not found |
| `410` | The deal was deleted in Bigin — removed from the dashboard on the spot |
| `502` | Bigin rejected the change |
| `503` | Bigin not configured or unreachable |

Served by `backend/modules/deals/services/dealWrite.js`.

---

## Ask (data assistant)

The Ask tab: a question in plain English, answered by querying this dashboard's own data and — for admins — Bigin live. READ-ONLY; no tool it can call writes anything. Open to reps as well as admins, because access control is applied per TOOL rather than at the router: every tool that reads owned data pins a rep to their own rows server-side, and the ones that cannot be scoped (ad spend, lead PII, provider billing, live Bigin lookups) refuse a rep by name. Needs OPENAI_API_KEY on the server; without it both endpoints still answer and report `configured: false`.

### `GET /api/agent/status`

**Any logged-in user.** Whether the assistant is configured, which model, and the tools this user may use.

**Request**

```bash
curl 'http://localhost:3000/api/agent/status' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/agent/status', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "configured": true,
  "model": "gpt-5",
  "isAdmin": false,
  "tools": [
    "query_tasks",
    "query_calls",
    "query_deals",
    "deal_outcomes",
    "run_aggregation"
  ]
}
```

Served by `backend/modules/agent/controllers/agentController.js`.

### `POST /api/agent/chat`

**Any logged-in user.** Ask a question. Returns the answer plus the tools it used to get there.

> Stateless: send the whole thread as `history` each turn and it comes back extended. Tool traffic from earlier turns is stripped server-side rather than replayed. `trace` is the provenance of the answer — every tool called, its arguments, and for run_aggregation the exact pipeline that ran, owner filter included. Rate limited to AGENT_RATE_MAX (default 20) questions per user per 5 minutes.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `message` | string | The question. Required, up to 4000 characters. |
| `history` | array | The conversation so far, as `{role: "user"\|"assistant", content}`. Optional; the last 40 turns are kept. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/agent/chat' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"message":"…","history":[]}'
```

```js
const res = await fetch('/api/agent/chat', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "answer": "WhatsApp (organic/DM) closed 82 deals worth ₹14,91,315 …",
  "trace": [
    {
      "tool": "run_aggregation",
      "args": {
        "collection": "deals"
      },
      "ok": true,
      "rows": 8,
      "ms": 41
    }
  ],
  "rounds": 2,
  "tokens": {
    "prompt": 4210,
    "completion": 380,
    "total": 4590
  },
  "model": "gpt-5"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Ask a question. / Questions are limited to 4000 characters. |
| `429` | Too many questions — the limit is 20 every 5 minutes. |
| `502` | The model provider could not be reached, or rejected the request. |
| `503` | The assistant is not configured on this server — OPENAI_API_KEY is unset. |

Served by `backend/modules/agent/controllers/agentController.js`.

---

## Calls

The Calls tab and the call drawer. Reps are hard-scoped to their own calls in every handler (callController.ownerScope) — including by id, so a rep cannot open a peer's transcript or stream their recording. Admins may pass `?owner=<email>`.

### `GET /api/calls`

**Any logged-in user.** Paged call list with filters.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `agent` | string | TeleCMI agent extension. |
| `status` | string | transcriptionStatus: pending \| done \| failed … |
| `leadId` | string | Only calls matched to this lead. |
| `search` | string | Matches lead name, lead phone, from, or to. |
| `from / to` | YYYY-MM-DD | Call start date window (`to` is inclusive to 23:59:59). |
| `minDuration` | number | Seconds. Use 30+ to skip rings and misses. |
| `owner` | email | Admin only — ignored (overridden) for a rep. |
| `page` | number | Default 1. |
| `limit` | number | Default 50, capped at 200. |

**Request**

```bash
curl 'http://localhost:3000/api/calls?minDuration=45&from=2026-08-01&to=2026-08-11&limit=20' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls?minDuration=45&from=2026-08-01&to=2026-08-11&limit=20', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 1873,
  "page": 1,
  "data": [
    {
      "_id": "66f2…",
      "cmiuid": "cmi-9f21…",
      "agentExt": "1002",
      "ownerEmail": "veera@focasedu.com",
      "leadName": "Rahul S",
      "leadPhone": "+919876543210",
      "startedAt": "2026-08-11T05:41:00.000Z",
      "duration": 214,
      "hasRecording": true,
      "transcriptionStatus": "done",
      "grade": {
        "score": 78
      }
    }
  ]
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/stats`

**Any logged-in user.** Headline counters: total, with recording, matched to a lead, graded, and per-agent volume.

**Request**

```bash
curl 'http://localhost:3000/api/calls/stats' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/stats', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "total": 1873,
  "withRecording": 1290,
  "matchedToLead": 1102,
  "graded": 1188,
  "byStatus": {
    "done": 1188,
    "pending": 84,
    "failed": 18
  },
  "byAgent": [
    {
      "agentExt": "1002",
      "calls": 612,
      "minutes": 2140
    }
  ]
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/outcomes`

**Any logged-in user.** Won/lost totals and the loss-reason breakdown. Reads Deals, so it counts closed deals with no recorded call too.

**Request**

```bash
curl 'http://localhost:3000/api/calls/outcomes' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/outcomes', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "won": 184,
  "lost": 512,
  "wonValue": 4820000,
  "winRate": 26,
  "reasons": [
    {
      "reason": "Budget",
      "count": 143
    },
    {
      "reason": null,
      "count": 61
    }
  ],
  "byOwner": [
    {
      "ownerEmail": "veera@focasedu.com",
      "ownerName": "Veera",
      "won": 41,
      "lost": 96
    }
  ]
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/grades`

**Any logged-in user.** The Scorecard payload — AI call grades rolled up per rep, per criterion, per call type.

> `coverage.eligible` counts calls that CAN be graded (audio exists and is long enough). `noAudio` is reported beside it, not folded in — those rang and were never answered.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `period` | string | today \| yesterday \| 7d \| 30d. Omit for all time. |
| `outcome` | string | won \| lost. Omit for every call, which is the default. |
| `owner` | email | Admin only; a rep always gets their own. |

**Request**

```bash
curl 'http://localhost:3000/api/calls/grades?period=7d' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/grades?period=7d', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "period": "7d",
  "coverage": {
    "graded": 96,
    "eligible": 104,
    "noAudio": 41,
    "dialled": 168,
    "pct": 92
  },
  "overall": {
    "gradeable": 96,
    "notGradeable": 6,
    "avg": 71,
    "median": 74,
    "bands": {
      "best": 8,
      "good": 51,
      "ok": 27,
      "weak": 10
    }
  },
  "perRep": [
    {
      "name": "Veera",
      "ownerEmail": "veera@focasedu.com",
      "totalCalls": 61,
      "connectedCalls": 44,
      "calls": 38,
      "avg": 76,
      "median": 78,
      "best": 94,
      "worst": 41,
      "bands": {
        "best": 4,
        "good": 22,
        "ok": 9,
        "weak": 3
      },
      "joinedAt": "2026-02-03T06:11:00.000Z"
    }
  ],
  "byCallType": [
    {
      "type": "discovery",
      "calls": 52,
      "avg": 74
    }
  ],
  "byCriterion": [
    {
      "criterion": "discovery",
      "calls": 96,
      "pct": 62
    }
  ],
  "recentDays": [
    {
      "date": "2026-08-11",
      "calls": 14,
      "avg": 73,
      "best": 2
    }
  ],
  "topCalls": [
    {
      "id": "66f2…",
      "lead": "Rahul S",
      "rep": "Veera",
      "score": 94,
      "callType": "closing",
      "summary": "Handled the fee objection and booked the payment.",
      "minutes": 7
    }
  ],
  "bottomCalls": []
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/journeys`

**Any logged-in user.** Closed leads with all their calls attached — a sale is a journey of several calls. Covers won AND lost.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `outcome` | string | won \| lost. Omit for both. |
| `reason` | string | Exact lost reason. |
| `upsold` | string | yes \| no — whether Bigin's Up_Scale is set. |
| `from / to` | YYYY-MM-DD | Deal CLOSING date window. |
| `search` | string | Lead name / phone / deal name. |
| `status` | string | Call-level transcription status. |
| `minDuration` | number | Call-level, seconds. |
| `minCalls` | number | Journeys with at least this many calls. |
| `hasCalls` | string | yes \| no. |
| `owner` | email | Admin only. |
| `page / limit` | number | Default 1 / 50. |

**Request**

```bash
curl 'http://localhost:3000/api/calls/journeys?outcome=lost&minCalls=2&limit=25' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/journeys?outcome=lost&minCalls=2&limit=25', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 512,
  "withCalls": 288,
  "withoutCalls": 224,
  "page": 1,
  "pages": 11,
  "data": [
    {
      "_id": "4876000000123456",
      "contactName": "Rahul S",
      "phone": "+919876543210",
      "outcome": "lost",
      "lostReason": "Budget",
      "upScale": null,
      "amount": 45000,
      "closingDate": "2026-07-28",
      "ownerEmail": "veera@focasedu.com",
      "products": [
        "CA Inter"
      ],
      "totalCalls": 4,
      "totalDuration": 1841,
      "longestCall": 812,
      "transcribed": 4,
      "pending": 0,
      "avgScore": 63.5,
      "firstCall": "2026-07-14T04:22:00.000Z",
      "lastCall": "2026-07-27T11:05:00.000Z",
      "calls": [
        {
          "_id": "66f2…",
          "startedAt": "2026-07-21T05:41:00.000Z",
          "duration": 214,
          "direction": "outbound",
          "agentExt": "1002",
          "ownerEmail": "veera@focasedu.com",
          "transcriptionStatus": "done",
          "hasRecording": true,
          "score": 61
        }
      ],
      "deal": {
        "id": "4876000000123456",
        "name": "Rahul S — CA Inter",
        "stage": "Closed Lost",
        "ownerName": "Veera",
        "lostReason": "Budget"
      }
    }
  ]
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/:id`

**Any logged-in user.** One call with its full transcript and grade breakdown.

**Path parameters**

| Name | Type | Description |
| --- | --- | --- |
| `:id` | ObjectId | The call's Mongo `_id` from the list. |

**Request**

```bash
curl 'http://localhost:3000/api/calls/:id' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/:id', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "_id": "66f2…",
    "transcript": [
      {
        "speaker": "agent",
        "text": "Good morning…",
        "start": 0.4
      }
    ],
    "grade": {
      "score": 78,
      "breakdown": {
        "callType": "discovery",
        "criteria": [
          {
            "name": "rapport",
            "score": 8,
            "note": "…"
          }
        ]
      }
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `403` | Not your call |
| `404` | Call not found |

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/:id/recording`

**Any logged-in user.** Stream the recording as browser-playable audio/mpeg. Supports Range, so the player can seek.

> Not JSON. Proxied and transcoded through the server so the TeleCMI secret never reaches the browser, then cached. Use it directly as an <audio> src.

**Request**

```bash
curl 'http://localhost:3000/api/calls/:id/recording' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/:id/recording', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response**

```http
HTTP/1.1 200 OK
Content-Type: audio/mpeg
Cache-Control: private, max-age=86400

<binary audio>
```

**Errors**

| Status | Message |
| --- | --- |
| `403` | Not your call |
| `404` | No recording for this call — or TeleCMI has not published the audio yet |
| `502` | Could not fetch recording |

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/pipeline-health`

**Admin only.** Is anything falling through the cracks? Read-only view of the audit the scheduler runs.

> `recoverable` is the number that means something is wrong: calls with audio that nothing is working on. The hourly audit re-queues those. Whole-system, hence admin-only.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `graceMinutes` | number | How long a call may sit unprocessed before it counts as stuck. |

**Request**

```bash
curl 'http://localhost:3000/api/calls/pipeline-health' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/pipeline-health', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "healthy": false,
  "recoverable": 3,
  "unscorable": {
    "transcribeFailed": 11,
    "gradeFailed": 2
  },
  "pending": {
    "transcription": 8,
    "grading": 1
  }
}
```

Served by `backend/modules/calls/controllers/callController.js`.

### `GET /api/calls/usage`

**Admin only.** What the AI pipeline has spent (Sarvam tokens, ElevenLabs audio) and what balance is left.

> Account-wide billing data, so admin-only. Each provider's balance failure is reported inside its own card — a broken ElevenLabs key never blanks the Sarvam numbers.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `days` | number | Window for the daily series. Clamped to 7–90, default 30. |
| `refresh` | '1' | Force a fresh ElevenLabs balance instead of the cached one. |

**Request**

```bash
curl 'http://localhost:3000/api/calls/usage?days=14' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/calls/usage?days=14', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "days": 14,
  "providers": {
    "sarvam": {
      "label": "Sarvam AI",
      "purpose": "Call grading (LLM)",
      "configured": true,
      "model": "sarvam-105b",
      "unit": "tokens",
      "balance": {
        "remaining": 812000
      },
      "lifetime": {
        "gradedCalls": 1188
      }
    },
    "elevenlabs": {
      "label": "ElevenLabs",
      "purpose": "Call transcription (speech-to-text)",
      "unit": "audio",
      "lifetime": {
        "transcribedCalls": 1206,
        "transcribedSeconds": 402118
      }
    }
  }
}
```

Served by `backend/modules/calls/controllers/usageController.js`.

### `POST /api/calls/sync`

**Admin only.** Pull recent answered calls from TeleCMI now (incremental, idempotent on cmiuid).

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `days` | number | How far back to pull. Default 2. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/calls/sync' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"days":0}'
```

```js
const res = await fetch('/api/calls/sync', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "created": 37,
  "updated": 112,
  "days": 2
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | TeleCMI not configured |
| `409` | A sync is already running |
| `502` | TeleCMI rejected the pull |

Served by `backend/modules/calls/controllers/callController.js`.

---

## Sales, Installments & Upsells

Deliberately NOT admin-only, unlike the rest of the calls module: every rep needs their own chase list. The controllers scope non-admins to their own deals.

### `GET /api/sales`

**Any logged-in user.** Every won deal (Closed with Sale) with its value, newest closing date first.

> The Sales tab groups these by the month of `closingDate`. `amount: 0` means no Amount in Bigin.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `owner` | email | Admins only — ignored for reps, who are pinned to their own deals. |

**Request**

```bash
curl 'http://localhost:3000/api/sales' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/sales', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 427,
  "totalValue": 9232714,
  "data": [
    {
      "id": "4876…",
      "dealName": "Rahul S — CA Inter",
      "contactName": "Rahul S",
      "contactPhone": "+919876543210",
      "phoneKey": "9876543210",
      "ownerName": "Veera",
      "ownerEmail": "veera@example.com",
      "closingDate": "2026-12-14",
      "amount": 45000,
      "products": [
        "CA Inter"
      ]
    }
  ]
}
```

Served by `backend/modules/calls/controllers/salesController.js`.

### `GET /api/installments`

**Any logged-in user.** Won deals with a balance outstanding, longest-overdue first.

**Request**

```bash
curl 'http://localhost:3000/api/installments' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/installments', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 63,
  "totalPending": 1284000,
  "totalPaid": 3536000,
  "upsold": 11,
  "data": [
    {
      "id": "4876…",
      "dealName": "Rahul S — CA Inter",
      "contactName": "Rahul S",
      "contactPhone": "+919876543210",
      "ownerName": "Veera",
      "amount": 45000,
      "paid": 20000,
      "pending": 25000,
      "closingDate": "2026-06-14",
      "upScale": null
    }
  ]
}
```

Served by `backend/modules/calls/controllers/installmentController.js`.

### `GET /api/upsells`

**Any logged-in user.** Won deals with Up_Scale set, newest first, priced against the product baseline.

> `noUpliftCount` is upsells that booked no extra money — almost always a data-entry miss in Bigin.

**Request**

```bash
curl 'http://localhost:3000/api/upsells' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/upsells', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 24,
  "wonCount": 184,
  "upsellRate": 13,
  "totalValue": 1104000,
  "totalUplift": 288000,
  "pendingValue": 214000,
  "noUpliftCount": 2,
  "data": [
    {
      "id": "4876…",
      "dealName": "Rahul S — CA Final",
      "upScale": "CA Final",
      "amount": 62000,
      "uplift": 17000
    }
  ]
}
```

Served by `backend/modules/calls/controllers/upsellController.js`.

---

## VSL watch time

How much of the sales video each lead actually watched. Reads a SECOND, read-only Mongo cluster owned by the VSL landing-page project and joins it to follow-ups on the last 10 digits of the phone. Not admin-only: a rep is scoped to VSL leads matching follow-ups they own, so they never see another rep's book — or a watcher who is not in the dashboard at all. With VSL_MONGO_URI unset every endpoint answers `configured: false` rather than failing.

### `GET /api/vsl/leads`

**Any logged-in user.** VSL leads in a date range with peak watch time, lead source and follow-up link.

> `watch.seconds` is the PEAK ever recorded in the event log, not the VSL lead record's own figure — that one is overwritten on every beacon and so falls when somebody reopens the video. `watch.basis` says which you got: `events` (measured), `lead` (the overwritable value, for rows with no events) or `none`. `totals` is computed before the optional filters, so the summary cards keep showing the whole range.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from` | YYYY-MM-DD | Defaults to 30 days ago. |
| `to` | YYYY-MM-DD | Defaults to today. |
| `owner` | email | Admins only — ignored for reps, who are pinned to their own leads. |
| `engagement` | string | all \| watched \| played \| opened \| sent \| none |
| `linked` | string | all \| linked \| unlinked. `unlinked` is always empty for a rep. |
| `search` | string | Matches VSL name, phone, or the linked contact name. |
| `limit` | number | Default 500, capped at 1000. Not paginated — see `truncated`. |

**Request**

```bash
curl 'http://localhost:3000/api/vsl/leads' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/vsl/leads', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "configured": true,
  "count": 214,
  "truncated": false,
  "totals": {
    "all": 214,
    "watched": 88,
    "played": 121,
    "opened": 160,
    "sent": 214,
    "notInDashboard": 12,
    "unjoinable": 3,
    "minutesTotal": 1042.5
  },
  "data": [
    {
      "leadId": "823c0a57…",
      "phone": "919876543210",
      "phoneKey": "9876543210",
      "name": "Rahul S",
      "linkSentAt": "2026-08-14T05:12:03.000Z",
      "firstOpenedAt": "2026-08-14T06:40:11.000Z",
      "firstPlayAt": "2026-08-14T06:40:29.000Z",
      "lastActivityAt": "2026-08-16T11:09:02.000Z",
      "openCount": 3,
      "watch": {
        "seconds": 752,
        "minutes": 12.5,
        "percentage": 45,
        "videoDuration": 1670,
        "events": 41,
        "completed": false,
        "basis": "events"
      },
      "engagement": "watched",
      "leadSource": {
        "key": "Meta Ads",
        "raw": "ig",
        "basis": "deal"
      },
      "dashboard": {
        "linked": true,
        "taskId": "9876543210",
        "contactName": "Rahul S",
        "ownerName": "Veera",
        "ownerEmail": "veera@focasedu.com",
        "status": "In Progress"
      }
    }
  ]
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid 'from' date: expected YYYY-MM-DD |

Served by `backend/modules/vsl/controllers/vslController.js`.

### `GET /api/vsl/status`

**Any logged-in user.** Whether the VSL cluster is wired up, and whether the watch map is warm.

> `peaks` is admin-only and is omitted — not nulled — for a rep.

**Request**

```bash
curl 'http://localhost:3000/api/vsl/status' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/vsl/status', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "configured": true,
  "db": "focas",
  "peaks": {
    "leads": 1420,
    "phoneKeys": 1388,
    "builtAt": "2026-08-16T11:00:00.000Z",
    "buildMs": 3120,
    "stale": false,
    "error": null
  }
}
```

Served by `backend/modules/vsl/controllers/vslController.js`.

---

## Analytics

The Analytics tab. One cached aggregate over every task; admin-only.

### `GET /api/analytics`

**Admin only.** Status / priority / due-date rollups and per-rep activity across all follow-ups.

> Served from a short-lived cache and de-duplicated in flight: two simultaneous callers share one computation rather than queueing a second full scan. Registered sales users with zero tasks are included, so a rep who did nothing shows as a row of zeros rather than vanishing from the table.

**Request**

```bash
curl 'http://localhost:3000/api/analytics' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/analytics', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "totals": {
    "total": 412,
    "completed": 61,
    "overdue": 63,
    "inProgress": 141,
    "salespeople": 5,
    "completionRate": 15
  },
  "users": [
    {
      "email": "veera@focasedu.com",
      "name": "Veera",
      "username": "veera",
      "registered": true,
      "total": 96,
      "completed": 21,
      "inProgress": 34,
      "notStarted": 41,
      "overdue": 12,
      "dueToday": 4,
      "notes": 143,
      "actions": 61,
      "completionRate": 22
    }
  ]
}
```

Served by `backend/controllers/analyticsController.js`.

---

## Marketing / Ads

Everything behind the Marketing, Sources and Ad Leads tabs. ADMIN ONLY WITHOUT EXCEPTION — ad spend, cost per lead and raw lead PII are management data. The gate is one `router.use(authenticate, requireAdmin)` above every handler, so a route added later cannot be born unprotected. TWO CURRENCIES: insight `spend` is in RUPEES, campaign/ad-set budgets are in PAISE. That is Meta's split, and every money response carries a `units` block naming which is which — format from that, never assume.

### `GET /api/ads/summary`

**Admin only.** Spend, impressions, clicks, CTR, CPC, leads and CPL for a date range.

> Scoped to CAMPAIGN-level insight rows. The mirror holds account-level rows for the same days too, so summing across levels would count every rupee twice.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Default: the last 30 days. Both are inclusive. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/summary?from=2026-08-01&to=2026-08-11' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/summary?from=2026-08-01&to=2026-08-11', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "range": {
      "from": "2026-08-01",
      "to": "2026-08-11"
    },
    "spend": 184220.5,
    "impressions": 1420331,
    "reach": 918240,
    "clicks": 18442,
    "ctr": 1.2984,
    "cpc": 9.99,
    "leads": 998,
    "cpl": 184.59,
    "insightRows": 231,
    "level": "campaign",
    "units": {
      "spend": "rupees",
      "budget": "paise"
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid 'from' date: expected YYYY-MM-DD / 'from' is after 'to' |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/campaigns`

**Admin only.** One row per campaign that spent anything in the range, with its metadata.

> Only campaigns WITH insight rows in the range appear. A campaign archived at Meta but still carrying spend comes back with `known: false` and a null name — dropping it would lose spend from a table that has to add up to the summary. `people` is unique phone numbers from Meta forms and landing-page forms; `leads` is Meta’s own count, which for website campaigns is pixel events. `purchases` is Meta’s website purchase events. `totals.people` counts each person once across campaigns.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Default: the last 30 days. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/campaigns' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/campaigns', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 14,
  "data": [
    {
      "campaignId": "120210…",
      "name": "CA Inter — Aug",
      "known": true,
      "status": "ACTIVE",
      "dailyBudget": 250000,
      "spend": 42180.25,
      "clicks": 4120,
      "leads": 231,
      "cpl": 182.6,
      "purchases": 26,
      "people": 198,
      "costPerPerson": 213.03
    }
  ],
  "totals": {
    "purchases": 26,
    "people": 1204,
    "costPerPerson": 251.4
  },
  "units": {
    "spend": "rupees",
    "budget": "paise"
  }
}
```

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/running-campaigns`

**Admin only.** Every campaign ACTIVE on Meta now, across all ad accounts, with its daily budget and recent spend.

> Budgets are paise, spend is rupees. An ad-set-budget campaign has no budget of its own, so its active ad sets’ budgets are summed and `budgetLevel` is `adset`. A campaign whose ad sets are all paused or finished has `delivering: false` and is left out of `totals.dailyBudget`. Spend is from the ad sync, last 7 days and month to date (IST).

**Request**

```bash
curl 'http://localhost:3000/api/ads/running-campaigns' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/running-campaigns', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "asOf": "2026-12-11",
    "accounts": [
      {
        "id": "1231717118050497",
        "name": "Focas Official Ad Account",
        "currency": "INR"
      }
    ],
    "campaigns": [
      {
        "campaignId": "120252554906290598",
        "name": "Foundation x META Form Campaign 1311",
        "accountId": "1231717118050497",
        "accountName": "Focas Official Ad Account",
        "objective": "OUTCOME_LEADS",
        "dailyBudget": 300000,
        "lifetimeBudget": null,
        "budgetLevel": "campaign",
        "activeAdsets": 1,
        "delivering": true,
        "spendLast7Days": 21599.5,
        "spendThisMonth": 38180.22
      }
    ],
    "totals": {
      "count": 11,
      "delivering": 11,
      "dailyBudget": 1840000,
      "spendLast7Days": 94480.37,
      "spendThisMonth": 133681.33
    }
  },
  "units": {
    "spend": "rupees",
    "cpc": "rupees",
    "cpl": "rupees",
    "dailyBudget": "paise",
    "lifetimeBudget": "paise"
  }
}
```

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/monthly-spend`

**Admin only.** Ad spend per month for each ad account (Meta’s own account totals), newest month first.

> `lastMonth` is the previous calendar month (IST). Rows synced before several ad accounts were supported appear under the `legacy` account. `dataFrom` is the earliest day the dashboard holds.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `months` | number | 1–24. Default 6. The current month is included, to date. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/monthly-spend' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/monthly-spend', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "thisMonth": "2026-12",
    "lastMonth": {
      "month": "2026-11",
      "byAccount": {
        "1231717118050497": 248354.56,
        "4420525698261822": 108379.44
      },
      "total": 407581.45,
      "daysWithSpend": 30
    },
    "months": [
      {
        "month": "2026-12",
        "byAccount": {
          "1231717118050497": 123473.69
        },
        "total": 164492.44,
        "daysWithSpend": 11
      }
    ],
    "accounts": [
      {
        "id": "1231717118050497",
        "name": "Focas Official Ad Account",
        "currency": "INR"
      }
    ],
    "dataFrom": "2026-06-26",
    "units": {
      "spend": "rupees"
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | months must be a whole number from 1 to 24 |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/google-spend`

**Admin only.** Google Ads: enabled campaigns with their daily budget and spend, plus spend per month — read live from Google.

> Cached 10 minutes. Never fails because of Google: when it is not set up the answer is `{ configured: false, missing: [...] }`, and when Google cannot be reached it is `{ configured: true, error }`. A campaign is `delivering` when Google’s primary status is ELIGIBLE, LIMITED or LEARNING; only those count in `totals.dailyBudget`, and a shared budget counts once. Budgets are paise, spend is rupees.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `months` | number | 1–24. Default 6. The current month is included, to date. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/google-spend' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/google-spend', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "configured": true,
    "asOf": "2026-12-11",
    "account": {
      "id": "6701725237",
      "name": "FOCAS Edu",
      "currency": "INR",
      "timeZone": "Asia/Calcutta"
    },
    "running": {
      "campaigns": [
        {
          "campaignId": "2178…",
          "name": "Search – CA Foundation",
          "channel": "Search",
          "status": "ELIGIBLE",
          "statusReasons": [],
          "delivering": true,
          "dailyBudget": 150000,
          "lifetimeBudget": null,
          "sharedBudget": false,
          "spendLast7Days": 6120.5,
          "spendThisMonth": 9870.25
        }
      ],
      "totals": {
        "count": 1,
        "delivering": 1,
        "dailyBudget": 150000,
        "spendLast7Days": 6120.5,
        "spendThisMonth": 9870.25
      }
    },
    "monthly": {
      "2026-12": 9870.25,
      "2026-11": 41250
    },
    "units": {
      "dailyBudget": "paise",
      "lifetimeBudget": "paise",
      "spend": "rupees"
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | months must be a whole number from 1 to 24 |

Served by `backend/modules/ads/services/googleAds.js`.

### `GET /api/ads/insights`

**Admin only.** The stored insight rows behind every number above — the "show me the receipts" endpoint.

> Returned exactly as stored — nothing is derived or reshaped here.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Default: the last 30 days. |
| `level` | string | account \| campaign \| adset \| ad. |
| `campaignId` | string | Narrow to one campaign. |
| `limit` | number | Default 500, 1–5000. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/insights?level=adset&campaignId=120210…&limit=100' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/insights?level=adset&campaignId=120210…&limit=100', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 100,
  "total": 1841,
  "data": [
    {
      "id": "66f3…",
      "level": "adset",
      "entityId": "1234…",
      "campaignId": "120210…",
      "dateStart": "2026-08-11",
      "dateStop": "2026-08-11",
      "spend": 3120.4,
      "impressions": 24110
    }
  ]
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid level 'x'. Expected one of: account, campaign, adset, ad |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/leads`

**Admin only.** The Ad Leads tab: web-form and Meta lead-form submissions, with their attribution.

> Use `unresolved=true` for the fix-me pile, not a null campaign id — an already-triaged "no campaign" lead also has a null id, so filtering on the column alone hands back a stack of already-answered questions. Each row carries a `status`, resolved from the Deal mirror FIRST and the follow-up Task second, because a contact with a closed-won deal has bought whatever their task still says: `won` / `lost` / `pipeline` (a deal exists and is open) / `followup` (a task but no deal) / `none` (nobody picked it up). `status.matchedBy` is carried out because the two joins are NOT equally strong: `lead-id` is Meta's own id on both sides — a fact; `phone` is a 10-digit key a family or a reused handset can share — an inference. A web lead can only ever match by phone. Check `truncated`: `status` and the Meta `linked` filter cannot be expressed in the query, so they are applied after the per-source cap, and a capped page is an upper bound rather than a complete answer.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Default: the last 30 days. Half-open on the upper bound, so `to` is fully included. |
| `source` | string | web \| meta. |
| `linked / unlinked` | boolean | Whether the lead is joined to a follow-up task. `unlinked=true` and `linked=false` are the same filter. |
| `unresolved` | boolean | WORKLIST: UTM strings nobody has mapped to a campaign yet. |
| `unmapped` | boolean | Leads an admin already triaged as having no Meta campaign (Google traffic, tests). |
| `campaignId` | string | Resolved campaign. |
| `status` | string | won \| lost \| pipeline \| followup \| none — see the note. |
| `limit` | number | Default 200, 1–1000. Applied PER SOURCE before the merge. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/leads?source=web&unresolved=true&limit=50' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/leads?source=web&unresolved=true&limit=50', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 50,
  "totals": {
    "web": 812,
    "meta": 186,
    "all": 998
  },
  "truncated": false,
  "range": {
    "from": "2026-07-13",
    "to": "2026-08-11"
  },
  "filters": {
    "source": "web",
    "unresolved": true,
    "campaignId": null,
    "status": null,
    "limit": 50
  },
  "data": [
    {
      "id": "66f4…",
      "source": "web",
      "capturedAt": "2026-08-11T05:02:11.000Z",
      "name": "Rahul S",
      "email": "rahul@example.com",
      "phone": "+919876543210",
      "phoneKey": "9876543210",
      "form": "counseling-form",
      "utm": {
        "source": "fb",
        "medium": "paid",
        "campaign": "ca-inter-aug",
        "content": null,
        "term": null
      },
      "campaignId": "120210…",
      "campaignName": "CA Inter — Aug",
      "resolvedBy": "exact",
      "linked": true,
      "task": {
        "id": "66f1…",
        "name": "Rahul S",
        "phone": "+919876543210"
      },
      "status": {
        "state": "won",
        "stage": "Closed with Sale",
        "taskStatus": "Completed",
        "amount": 45000,
        "closingDate": "2026-08-09",
        "matchedBy": "phone"
      }
    }
  ]
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid source 'x'. Expected 'web' or 'meta'. |
| `400` | Invalid status 'x'. Expected one of won, lost, pipeline, followup, none. |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/sources`

**Admin only.** The Sources tab: which lead source closed the deal, and the campaign behind it.

> The default really is all time, unlike every other ads route — you cannot judge a channel on 30 days of a business with 184 lifetime sales. `spend` is the campaign's LIFETIME in the insight mirror while `revenue` is only the window's deals, so `roas` ranks campaigns against each other; it does not audit a return.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | OPTIONAL here, and both-or-neither. Windows deal CLOSING dates; omit for all time. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/sources' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/sources', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "bySource": [
      {
        "source": "Facebook Ads",
        "won": 61,
        "revenue": 1840000
      }
    ],
    "fromAds": {
      "available": true,
      "wonWithLeadId": 84,
      "tracedToCampaign": 71,
      "unmatchedLeadIds": 13,
      "spendBasis": "campaign lifetime in the insight mirror",
      "campaigns": [
        {
          "campaignId": "120210…",
          "name": "CA Inter — Aug",
          "won": 22,
          "revenue": 684000,
          "spend": 142100.5,
          "roas": 4.81,
          "cac": 6459
        }
      ]
    }
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Provide both 'from' and 'to', or neither. |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/reconciliation`

**Admin only.** Does account-level spend agree with the sum of campaign-level spend?

> Two independent pulls from Meta, so a gap is a real signal with two plausible causes: spend not attached to any campaign, or a sync that did not finish. The endpoint cannot tell them apart and does not try. `comparable: false` means "run a sync", not "reconciled".

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Default: the last 30 days. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/reconciliation' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/reconciliation', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "range": {
      "from": "2026-07-13",
      "to": "2026-08-11"
    },
    "accountSpend": 184900,
    "campaignSpend": 184220.5,
    "difference": 679.5,
    "accountRows": 30,
    "campaignRows": 231,
    "comparable": true,
    "units": {
      "spend": "rupees"
    }
  }
}
```

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/campaign-aliases`

**Admin only.** The UTM → campaign alias table, plus the worklist it exists to shrink.

> An alias is an operator's assertion that a raw `utm_campaign` string means a particular Meta campaign — or that it means no campaign at all. `unresolved` is every tagged UTM that resolved to nothing AND has no alias row, ordered by lead count: that ordering says what the next alias is worth, in leads. A deliberately-unmapped UTM is absent from it, because leaving a triaged string on the worklist forever is the problem the table solves.

**Request**

```bash
curl 'http://localhost:3000/api/ads/campaign-aliases' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/campaign-aliases', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 12,
  "unresolvedLeads": 143,
  "data": [
    {
      "key": "cainteraug",
      "utmCampaign": "CA-Inter Aug",
      "campaignId": "120210…",
      "campaignName": "CA Inter — Aug",
      "mapped": true,
      "campaignKnown": true,
      "note": "Landing page tags it with a space.",
      "leads": 231,
      "spellings": [
        {
          "utmCampaign": "CA-Inter Aug",
          "leads": 190
        },
        {
          "utmCampaign": "ca_inter_aug",
          "leads": 41
        }
      ],
      "createdBy": {
        "id": "66f1…",
        "name": "Kavya R"
      },
      "updatedBy": null,
      "createdAt": "2026-07-02T10:14:00.000Z",
      "updatedAt": "2026-07-02T10:14:00.000Z"
    }
  ],
  "unresolved": [
    {
      "key": "summerpush",
      "utmCampaign": "summer-push",
      "leads": 88
    }
  ]
}
```

Served by `backend/modules/ads/routes/campaignAliases.js`.

### `POST /api/ads/campaign-aliases`

**Admin only.** Create — or overwrite — one alias. Idempotent.

> The key is derived from `utmCampaign`, so posting the same alias twice is one upsert on one row — the second call answers 200 with `created: false` and leaves createdBy/createdAt alone. A campaignId that is not in the mirror is REFUSED: a typo would otherwise attribute leads to a campaign with no name, no spend and no CPL, which looks resolved and shows nothing. Adding an alias changes what FUTURE resolutions do — existing leads keep their stored campaign until `scripts/resolveLeadCampaigns.js` is re-run.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `utmCampaign` | string | The raw UTM string. Required. The key is derived from it. |
| `campaignId` | string \| null | Meta campaign id. Omit or send null to record "this UTM has no Meta campaign". |
| `note` | string | Why, for the next person. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/ads/campaign-aliases' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"utmCampaign":"…","campaignId":"…","note":"…"}'
```

```js
const res = await fetch('/api/ads/campaign-aliases', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "created": true,
  "data": {
    "key": "summerpush",
    "utmCampaign": "summer-push",
    "campaignId": "120211…",
    "mapped": true,
    "note": null
  },
  "message": "Alias created. Re-run scripts/resolveLeadCampaigns.js to apply it to existing leads."
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | utmCampaign is required. |
| `400` | '…' has no letters or digits, so it cannot be aliased. |
| `400` | No campaign '…' in the mirror. Sync first, or check the id. |

Served by `backend/modules/ads/routes/campaignAliases.js`.

### `PUT /api/ads/campaign-aliases/:key`

**Admin only.** Change what an existing alias points at.

> The raw UTM string is NOT editable here: change it and you have a different alias, so POST that one and DELETE this one.

**Path parameters**

| Name | Type | Description |
| --- | --- | --- |
| `:key` | string | The NORMALIZED key from the list endpoint, not the raw UTM string — the raw one may contain spaces and punctuation a URL path would mangle. |

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `campaignId` | string \| null | Omit to leave it as it is. |
| `note` | string | Omit to leave it as it is. |

**Request**

```bash
curl -X PUT 'http://localhost:3000/api/ads/campaign-aliases/:key' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"campaignId":"…","note":"…"}'
```

```js
const res = await fetch('/api/ads/campaign-aliases/:key', {
  method: 'PUT',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "key": "summerpush",
    "utmCampaign": "summer-push",
    "campaignId": null,
    "mapped": false,
    "note": "Google Ads traffic."
  },
  "message": "Alias updated. Re-run scripts/resolveLeadCampaigns.js to apply it to existing leads."
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | No campaign '…' in the mirror. |
| `404` | No alias '…'. |

Served by `backend/modules/ads/routes/campaignAliases.js`.

### `DELETE /api/ads/campaign-aliases/:key`

**Admin only.** Untriage a UTM string — put it back on the unresolved worklist.

> The leads this alias already resolved KEEP their stored campaign until the backfill is re-run — deleting an alias does not silently un-attribute history behind the operator's back. `leads` tells you how big the pile you just put back is.

**Path parameters**

| Name | Type | Description |
| --- | --- | --- |
| `:key` | string | The normalized key. |

**Request**

```bash
curl -X DELETE 'http://localhost:3000/api/ads/campaign-aliases/:key' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/campaign-aliases/:key', {
  method: 'DELETE',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "deleted": true,
  "data": {
    "key": "summerpush",
    "utmCampaign": "summer-push",
    "campaignId": null,
    "mapped": false
  },
  "leads": 88,
  "message": "Alias deleted. 88 lead(s) still carry its stored result; re-run scripts/resolveLeadCampaigns.js to clear them."
}
```

**Errors**

| Status | Message |
| --- | --- |
| `404` | No alias '…'. |

Served by `backend/modules/ads/routes/campaignAliases.js`.

### `GET /api/ads/sync/history`

**Admin only.** The sync audit trail, newest first — plus whether one is running right now.

> Poll this for progress after POST /api/ads/sync — that call returns before the work finishes.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `limit` | number | Default 50, 1–200. |
| `resource` | string | campaigns \| adsets \| ads \| insights \| leads. |

**Request**

```bash
curl 'http://localhost:3000/api/ads/sync/history' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/sync/history', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 50,
  "running": false,
  "configured": true,
  "cplCache": {
    "entries": 14,
    "ageMs": 41200
  },
  "data": [
    {
      "id": "66f5…",
      "resource": "insights",
      "startedAt": "2026-08-11T04:00:00.000Z",
      "finishedAt": "2026-08-11T04:03:41.000Z",
      "upserted": 231,
      "ok": true
    }
  ]
}
```

Served by `backend/modules/ads/routes/ads.js`.

### `POST /api/ads/sync/now`

**Admin only.** The Sync Meta button: fetch this month (and the last 7 days) from Meta, in seconds.

> Answers 202 at once; poll GET /api/ads/sync/now until `running` is false. `state` is "started", "running" (joined a sync already out) or "fresh" (synced under a minute ago).

**Request**

```bash
curl -X POST 'http://localhost:3000/api/ads/sync/now' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/sync/now', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "state": "started"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `429` | Meta is limiting requests right now. Try again in 5 minutes. |
| `503` | Meta is not configured (set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID). |

Served by `backend/modules/ads/routes/ads.js`.

### `GET /api/ads/sync/now`

**Admin only.** Whether a sync is running, how the last one ended, and how old the figures are.

> `skipped` names parts that could not be refreshed although the spend was.

**Request**

```bash
curl 'http://localhost:3000/api/ads/sync/now' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/ads/sync/now', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "running": false,
  "error": null,
  "skipped": [],
  "lastSyncedAt": "2026-12-25T13:32:00.000Z"
}
```

Served by `backend/modules/ads/routes/ads.js`.

### `POST /api/ads/sync`

**Admin only.** Start a full Meta sync now. Answers 202 once the run has STARTED, not when it finishes.

> A full sync runs for minutes; holding the request open would hit every proxy timeout between here and the browser. Watch GET /api/ads/sync/history instead. At most once every 30 minutes, counted from the last attempt on any server sharing the database.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `from / to` | YYYY-MM-DD | Optional, both-or-neither. Omit to sync the default window. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/ads/sync' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"from":"…"}'
```

```js
const res = await fetch('/api/ads/sync', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "accepted": true,
  "startedAt": "2026-08-11T09:14:22.000Z",
  "range": null
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Provide both 'from' and 'to', or neither. |
| `409` | A sync is already in progress. Try again once it finishes. |
| `429` | Full sync ran 10 minutes ago. Try again in 20 minutes, or use Sync Meta for today's figures. |
| `503` | Meta is not configured (set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID). |

Served by `backend/modules/ads/routes/ads.js`.

---

## Web lead ingest

The ONE unauthenticated write surface in this backend — the Focas landing pages post captured leads here. It carries no user session, but it is not open: it owns its own CORS allowlist (CORS_ORIGINS), a shared secret (LEAD_INGEST_TOKEN), and a per-IP rate limit. app.js mounts it ahead of every authenticated router so its openness cannot leak sideways onto a neighbouring route.

### `POST /api/leads/web`

**No auth.** Capture a landing-page lead with the UTM tags from the click URL.

> Any field NOT in that table is DROPPED — that is what stops a caller setting the resolution fields (phoneKey, resolvedCampaignId, resolvedBy, linkedTaskId) itself. A hidden `company` field is a honeypot: if it arrives filled, the response is a normal 202 and nothing is stored, so a bot cannot tell a rejection from an acceptance. Campaign resolution and task linking run before the response, but can never fail it — a lead is worth more than its attribution.

**Headers**

| Name | Description |
| --- | --- |
| `X-Lead-Ingest-Token` | The LEAD_INGEST_TOKEN shared secret. Compared in constant time. |
| `Content-Type` | application/json |

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `name / firstName / lastName` | string | ≤ 200 chars each. |
| `email` | string | ≤ 200. Lenient — an unparseable email is still a lead worth having. |
| `phone` | string \| number | ≤ 40. A number is accepted and stringified. |
| `caStatus / attempt / language` | string | Qualification answers, ≤ 100. |
| `city / state` | string | ≤ 120. |
| `utmSource / utmMedium` | string | ≤ 200. |
| `utmCampaign / utmContent / utmTerm` | string | ≤ 300. |
| `landingUrl / referrer` | string | ≤ 2000. |
| `source` | string | ≤ 120, e.g. 'counseling-form'. |
| `biginContactId` | string | ≤ 120. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/leads/web' \
  -H 'X-Lead-Ingest-Token: <value>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"…","email":"…","phone":0,"caStatus":"…","city":"…","utmSource":"…","utmCampaign":"…","landingUrl":"…","source":"…","biginContactId":"…"}'
```

```js
const res = await fetch('/api/leads/web', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Lead-Ingest-Token': '<value>',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "ok": true,
  "id": "66f4a1b2c3d4e5f607182930"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | Invalid request — with an `errors` array naming each field |
| `401` | Missing or bad X-Lead-Ingest-Token |
| `429` | Too many submissions. Please try again shortly. (60/min per IP; WEB_LEAD_RATE_MAX) |

Served by `backend/modules/ads/controllers/webLeadController.js`.

### `GET /api/leads/web`

**Admin only.** Stored web leads, newest first.

> Every row is raw lead PII, so JWT + admin. The retired CRM served this openly; that was a defect.

**Query parameters**

| Name | Type | Description |
| --- | --- | --- |
| `limit` | number | Default 500, 1–1000. |

**Request**

```bash
curl 'http://localhost:3000/api/leads/web' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/leads/web', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 500,
  "data": [
    {
      "id": "66f4…",
      "name": "Rahul S",
      "phone": "+919876543210",
      "utmCampaign": "ca-inter-aug",
      "createdAt": "2026-08-11T05:02:11.000Z"
    }
  ]
}
```

Served by `backend/modules/ads/controllers/webLeadController.js`.

---

## WhatsApp, users & health

The remaining surfaces: WhatsApp templates, user administration, and the liveness probe.

### `POST /api/bigin/sync`

**Any logged-in user.** The Sync Bigin button: bring in follow-ups, leads, deals and calls changed in Bigin, now.

> Answers 202 at once; poll GET /api/bigin/sync until `running` is false. `state` is "started", "running" (joined a sync already out) or "fresh" (synced under a minute ago). One sync a minute over all users and servers. Reads Bigin only.

**Request**

```bash
curl -X POST 'http://localhost:3000/api/bigin/sync' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/bigin/sync', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "state": "started"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `429` | Bigin is limiting requests right now. Try again in 5 minutes. |
| `503` | Bigin is not connected on this server. |

Served by `backend/routes/biginSync.js`.

### `POST /api/bigin/sync/full`

**Admin only.** Full Bigin sync: read every deal, lead and follow-up and 30 days of calls, and fix what differs.

> Takes a few minutes; poll GET /api/bigin/sync. Once every 30 minutes over all servers, 5 after a failure.

**Request**

```bash
curl -X POST 'http://localhost:3000/api/bigin/sync/full' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/bigin/sync/full', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "state": "started"
}
```

**Errors**

| Status | Message |
| --- | --- |
| `403` | Admin access required |
| `429` | Full Bigin sync ran 10 minutes ago. Try again in 20 minutes, or use Sync Bigin for the latest changes. |
| `503` | Bigin is not connected on this server. |

Served by `backend/routes/biginSync.js`.

### `GET /api/bigin/sync`

**Any logged-in user.** Whether a Bigin sync is running, how the last one ended, and how old the data is.

> `skipped` names the parts that failed although the rest was brought in.

**Request**

```bash
curl 'http://localhost:3000/api/bigin/sync' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/bigin/sync', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "running": false,
  "error": null,
  "skipped": [],
  "lastSyncedAt": "2026-12-26T05:10:00.000Z",
  "lastFullAt": null
}
```

Served by `backend/routes/biginSync.js`.

### `GET /api/wati/templates`

**Any logged-in user.** Approved WhatsApp templates of the provider in use (WHATSAPP_PROVIDER: WATI or the FOCAS CRM), for the composer in the task drawer.

> Always 200. `configured: false` with an `error` string is how "WhatsApp is not set up" is reported — the composer says so instead of failing.

**Request**

```bash
curl 'http://localhost:3000/api/wati/templates' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/wati/templates', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "configured": true,
  "templates": [
    {
      "name": "followup_reminder",
      "category": "UTILITY",
      "language": "en",
      "params": [
        "name",
        "date"
      ]
    }
  ],
  "error": null
}
```

Served by `backend/controllers/watiController.js`.

### `GET /api/users`

**Admin only.** All dashboard users, oldest first. Password hashes are never returned.

**Request**

```bash
curl 'http://localhost:3000/api/users' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/users', {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "users": [
    {
      "id": "66f1…",
      "name": "Veera",
      "username": "veera",
      "role": "sales",
      "ownerEmail": "veera@focasedu.com"
    }
  ]
}
```

Served by `backend/controllers/userController.js`.

### `POST /api/users`

**Admin only.** Create a sales or admin user.

**Request body (JSON)**

| Name | Type | Description |
| --- | --- | --- |
| `name` | string | Required. |
| `username` | string | Required, lowercased, unique. |
| `password` | string | Required. Hashed with bcrypt before storage. |
| `role` | string | 'admin' or 'sales'. Anything else becomes 'sales'. |
| `ownerEmail` | email | Required for sales users — their Zoho Owner email. This is what scopes every rep response. |

**Request**

```bash
curl -X POST 'http://localhost:3000/api/users' \
  -H 'Authorization: Bearer <YOUR_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"…","username":"…","password":"…","role":"…","ownerEmail":"…"}'
```

```js
const res = await fetch('/api/users', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ … }),
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "user": {
    "id": "66f6…",
    "name": "Divya",
    "username": "divya",
    "role": "sales",
    "ownerEmail": "divya@focasedu.com"
  }
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | name, username and password are required / ownerEmail is required for sales users |
| `409` | Username already exists |

Served by `backend/controllers/userController.js`.

### `DELETE /api/users/:id`

**Admin only.** Remove a user.

**Path parameters**

| Name | Type | Description |
| --- | --- | --- |
| `:id` | ObjectId | From GET /api/users. |

**Request**

```bash
curl -X DELETE 'http://localhost:3000/api/users/:id' \
  -H 'Authorization: Bearer <YOUR_TOKEN>'
```

```js
const res = await fetch('/api/users/:id', {
  method: 'DELETE',
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true
}
```

**Errors**

| Status | Message |
| --- | --- |
| `400` | You cannot delete your own account |

Served by `backend/controllers/userController.js`.

### `GET /health`

**No auth.** Liveness probe. No auth, no database read.

**Request**

```bash
curl 'http://localhost:3000/health'
```

```js
const res = await fetch('/health', {
});
const json = await res.json();
```

**Response** `200`

```json
{
  "status": "ok"
}
```

Served by `backend/app.js`.

---

## Inbound webhooks

These are called BY third parties, not by you — listed so the whole surface is documented in one place. All three answer immediately and do the slow work after responding, because a webhook sender that times out retries. Bodies are parsed leniently: a malformed or NDJSON body is recovered from the raw bytes rather than 400-ing a lead away (app.js).

### `POST /webhook`

**No auth.** Zoho Flow posts a follow-up task here. Deduped by contact; a single object or an array both work.

> Two fields Zoho Flow never maps — the contact phone and `Task_Category` — are read back from the Bigin API AFTER the 200, then the task is re-upserted.

**Request**

```bash
curl -X POST 'http://localhost:3000/webhook'
```

```js
const res = await fetch('/webhook', {
  method: 'POST',
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "message": "Webhook received",
  "count": 1
}
```

Served by `backend/controllers/webhookController.js`.

### `GET /webhook`

**No auth.** Raw stored task bodies, newest first. Predates /api/tasks; kept for debugging.

> Unauthenticated and returns lead bodies. Use /api/tasks instead — that one is scoped per role. Do not expose this route publicly.

**Request**

```bash
curl 'http://localhost:3000/webhook'
```

```js
const res = await fetch('/webhook', {
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true,
  "count": 412,
  "data": [
    {
      "id": "4876…",
      "receivedAt": "2026-08-11T06:12:44.101Z",
      "body": {}
    }
  ]
}
```

Served by `backend/controllers/webhookController.js`.

### `POST /webhook/call`

**No auth.** TeleCMI posts a finished call here. The call is stored, then transcribed and graded in the background.

> Unrecognised payloads are answered 200 with the field names that arrived, so a changed TeleCMI schema shows up in the logs instead of vanishing into a retry loop.

**Request**

```bash
curl -X POST 'http://localhost:3000/webhook/call'
```

```js
const res = await fetch('/webhook/call', {
  method: 'POST',
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true
}
```

Served by `backend/modules/calls/controllers/callWebhookController.js`.

### `POST /webhook/deal`

**No auth.** Bigin posts a deal create/update here — this is what makes a call journey won or lost.

**Request**

```bash
curl -X POST 'http://localhost:3000/webhook/deal'
```

```js
const res = await fetch('/webhook/deal', {
  method: 'POST',
});
const json = await res.json();
```

**Response** `200`

```json
{
  "success": true
}
```

Served by `backend/modules/calls/controllers/callWebhookController.js`.

