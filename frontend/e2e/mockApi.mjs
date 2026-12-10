// A stand-in backend for the browser test. It answers exactly the calls the
// lead page and the deal form make, records every write, and can be told to
// fail — so the test drives the real UI without touching Mongo or Bigin.

import http from 'node:http';
import { createRequire } from 'node:module';

// The Pitches page is served by the REAL backend roll-up, so the browser test
// checks real numbers, not numbers this mock made up.
const require = createRequire(import.meta.url);
const { summarize, parseQuery } = require('../../backend/modules/deals/services/pitchReport.js');

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const NOW = new Date();
const THIS_1ST = iso(new Date(NOW.getFullYear(), NOW.getMonth(), 1));
const TODAY = iso(NOW);
const PREV_15TH = iso(new Date(NOW.getFullYear(), NOW.getMonth() - 1, 15));
export const PITCH_DATES = { THIS_1ST, TODAY, PREV_15TH };

export function startMockApi(port) {
  const state = {
    zohoSync: true,
    biginContactId: 'C1',
    deals: [
      {
        _id: 'd1',
        zohoId: '555',
        name: 'Aparna — FS 11',
        stage: 'In Progress',
        outcome: 'open',
        amount: 30000,
        ownerName: 'Balaji',
        pitched: true,
        pitchedDate: null, // ticked in Bigin without a date — the edge case
        courseCategory: 'FS - 11',
      },
    ],
    requests: [], // every write: { method, path, body }
    leadQueries: [], // every GET /api/leads-list query, as a plain object
    me: { name: 'balaji', role: 'sales', ownerEmail: 'rep@focas.com' },
    pitchQueries: [],
    pitchDeals: [
      { zohoId: 'p1', name: 'Rep deal A', contactName: 'Aparna Sundar', contactPhoneKey: '9986410009', ownerEmail: 'rep@focas.com', ownerName: 'Balaji', pitched: true, pitchedDate: TODAY, courseCategory: 'FS - 11', stage: 'In Progress', outcome: 'open', amount: 30000 },
      { zohoId: 'p2', name: 'Rep deal B', contactName: '=cmd|calc', contactPhoneKey: '9986410010', ownerEmail: 'rep@focas.com', ownerName: 'Balaji', pitched: true, pitchedDate: THIS_1ST, courseCategory: 'Final', stage: 'Closed with Sale', outcome: 'won', amount: 45000 },
      { zohoId: 'p3', name: 'Other deal', contactName: 'Secret Lead', contactPhoneKey: '9986410011', ownerEmail: 'other@focas.com', ownerName: 'Veera', pitched: true, pitchedDate: THIS_1ST, courseCategory: 'FS - 11', stage: 'Closed without Sale', outcome: 'lost', amount: null },
      { zohoId: 'p4', name: 'Last month', contactName: 'Old Lead', contactPhoneKey: '9986410012', ownerEmail: 'other@focas.com', ownerName: 'Veera', pitched: true, pitchedDate: PREV_15TH, courseCategory: 'F2F - Intermediate', stage: 'Later', outcome: 'open', amount: null },
      // Ticked Pitched without a Pitched Date, created today: counts in This month.
      { zohoId: 'p6', name: 'Ticked, no date', contactName: 'Aaksah', contactPhoneKey: '9986410014', ownerEmail: 'other@focas.com', ownerName: 'Veera', pitched: true, pitchedDate: null, createdTime: new Date().toISOString(), courseCategory: 'FS - 11', stage: 'New Lead', outcome: 'open', amount: null },
      { zohoId: 'p5', name: 'No date', contactName: 'Undated Lead', contactPhoneKey: '9986410013', ownerEmail: 'other@focas.com', ownerName: 'Veera', pitched: true, pitchedDate: null, courseCategory: null, stage: 'New Lead', outcome: 'open', amount: null },
    ],
    pitchUsers: [
      { _id: 'u1', name: 'Balaji', ownerEmail: 'rep@focas.com', role: 'sales' },
      { _id: 'u2', name: 'Veera', ownerEmail: 'other@focas.com', role: 'sales' },
      { _id: 'u3', name: 'Idle Rep', ownerEmail: 'idle@focas.com', role: 'sales' },
    ],
    leadCourses: [{ name: 'F2F - Intermediate', count: 2 }, { name: 'FS - 11', count: 1 }],
    failNext: null, // { status, message } — the next write answers this
    formOptions: {
      success: true,
      pipeline: 'Sale',
      stages: ['New Lead', 'In Progress', 'Later', 'Closed with Sale', 'Closed without Sale'],
      courseCategories: ['F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12'],
      missing: [],
    },
  };

  const profile = () => ({
    success: true,
    zohoSync: state.zohoSync,
    data: {
      phoneKey: '9986410009',
      header: { name: 'Aparna Sundar', phone: '+919986410009', state: 'open', ownerName: 'Balaji' },
      latestTask: null,
      olderTasks: [],
      webLeads: [],
      metaLeads: [],
      deals: state.deals,
      biginContactId: state.biginContactId,
      calls: [],
      timeline: [{ at: '2026-12-01T10:00:00Z', kind: 'deal', text: 'Deal opened', by: 'Balaji' }],
      vsl: null,
      vslConfigured: false,
      acquisition: null,
    },
  });

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url.split('?')[0];
      const body = raw ? JSON.parse(raw) : undefined;

      if (url === '/api/auth/me') return send(res, 200, { success: true, user: state.me });
      if (url === '/api/deals/pitch-report') {
        const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
        state.pitchQueries.push(q);
        const f = parseQuery(q);
        if (f.error) return send(res, 400, { success: false, message: f.error });
        // The server's scope rule: a rep is pinned to their own deals.
        const admin = state.me.role === 'admin';
        const mine = (d) => (d.ownerEmail || '').toLowerCase() === state.me.ownerEmail;
        if (!admin) f.owner = state.me.ownerEmail;
        const deals = admin ? state.pitchDeals : state.pitchDeals.filter(mine);
        const users = admin ? state.pitchUsers : state.pitchUsers.filter((u) => u.ownerEmail === state.me.ownerEmail);
        return send(res, 200, { success: true, scope: admin ? 'all' : 'own', ...summarize(deals, users, f) });
      }
      if (url.startsWith('/api/lead-profile/')) return send(res, 200, profile());
      if (url === '/api/deals/form-options') return send(res, 200, state.formOptions);
      if (url === '/api/leads-list') {
        state.leadQueries.push(Object.fromEntries(new URL(req.url, 'http://x').searchParams));
        const row = (phoneKey, name, pitch) => ({
          phoneKey, name, phone: `+91${phoneKey}`, state: 'pipeline', stage: null, ownerName: 'Balaji',
          ownerEmail: 'rep@focas.com', source: 'Meta form', campaign: null, nextFollowUp: null,
          createdAt: '2026-12-01T10:00:00Z', lastActivity: '2026-12-09T10:00:00Z', unassigned: false,
          counts: { tasks: 0, forms: 1, deals: 1 }, ...pitch,
        });
        const rows = [
          row('9986410009', 'Aparna Sundar', { pitched: true, pitchedDate: '2026-12-03', courses: ['FS - 11'] }),
          row('9986410010', 'Kannan R', { pitched: true, pitchedDate: null, courses: ['F2F - Intermediate', 'FS - 11'] }),
          row('9986410011', 'No Pitch', { pitched: false, pitchedDate: null, courses: [] }),
        ];
        return send(res, 200, {
          success: true, total: rows.length, page: 1, limit: 50, rows,
          facets: {
            total: 3, byState: { won: 0, lost: 0, pipeline: 3, followup: 0, none: 0 }, byStage: {},
            unassigned: 0, sources: ['Meta form'], owners: [],
            byPitched: { yes: 2, no: 1 }, courses: state.leadCourses, noCourse: 1,
          },
        });
      }

      if (url.startsWith('/api/deals') && (req.method === 'POST' || req.method === 'PATCH')) {
        state.requests.push({ method: req.method, path: url, body });
        if (state.failNext) {
          const f = state.failNext;
          state.failNext = null;
          // 410: the deal was deleted in Bigin — the server drops its copy.
          if (f.status === 410) state.deals = state.deals.filter((d) => d.zohoId !== url.split('/').pop());
          return send(res, f.status, { success: false, message: f.message });
        }
        if (req.method === 'POST') {
          state.deals = [
            { _id: `d${state.deals.length + 1}`, zohoId: '777', name: body.dealName, stage: body.stage, outcome: 'open', pitched: body.pitched, pitchedDate: body.pitchedDate, courseCategory: body.courseCategory },
            ...state.deals,
          ];
          return send(res, 201, { success: true, zohoId: '777' });
        }
        const id = url.split('/').pop();
        state.deals = state.deals.map((d) => (d.zohoId === id ? { ...d, ...body } : d));
        return send(res, 200, { success: true, zohoId: id });
      }

      // Anything else the shell asks for (badges, templates…): an empty success.
      return send(res, 200, { success: true, data: [], templates: [], configured: false });
    });
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state })));
}
