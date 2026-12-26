// Guard tests for GET /api/leads-list — groupLeads() and selectRows().
//
//   node modules/leads/scripts/testLeadList.js     (from backend/)
//   npm test                                       (from backend/)
//
// Pure functions over plain fixtures: no database, no .env. A failure here is a
// rep seeing a colleague's lead, or one person showing up as three rows.

const assert = require('assert');
const { groupLeads, selectRows } = require('../services/leadList');

const REP_A = 'a@focasedu.com';
const REP_B = 'b@focasedu.com';
const REP_CALLS = 'calls@focasedu.com';

const PK_ALL = '9000000001'; // task (A) + web form + meta form + deal (B)
const PK_FRESH = '9000000002'; // web form only — nobody owns it
const PK_CALLED = '9000000003'; // meta form, claimed by a call from REP_CALLS
const PK_WON = '9000000004'; // deal only, won, owned by B
const PK_CALL_ONLY = '9000000005'; // a call and nothing else — not a lead

const SOURCES = {
  tasks: [
    {
      phoneKey: PK_ALL,
      phone: '+91 90000 00001',
      leadSource: 'web',
      receivedAt: new Date('2026-09-10T10:00:00Z'),
      body: [
        {
          Status: 'Open',
          Due_Date: '2026-09-20',
          Owner: { name: 'Rep A', email: REP_A },
          Who_Id: { name: 'Asha Patel' },
          Created_Time: '2026-09-01T15:30:00+05:30',
          Modified_Time: '2026-09-12T13:30:00+05:30',
        },
        { Status: 'Completed', Due_Date: '2026-09-02', Owner: { name: 'Rep A', email: REP_A } },
        { Status: 'Open', Due_Date: '2026-09-15', Owner: { name: 'Rep A', email: REP_A } },
      ],
    },
  ],
  webLeads: [
    { phoneKey: PK_ALL, name: 'Asha P', createdAt: new Date('2026-08-30T06:00:00Z'), utmCampaign: 'aug', resolvedCampaignId: 'c1' },
    { phoneKey: PK_FRESH, name: 'Fresh Lead', phone: '9000000002', createdAt: new Date('2026-09-18T06:00:00Z'), utmCampaign: 'sept-raw' },
  ],
  metaLeads: [
    { _id: 'm1', phoneKey: PK_ALL, createdTime: '2026-08-29T05:00:00+0000', campaignId: 'c1', fieldData: [] },
    {
      _id: 'm2',
      phoneKey: PK_CALLED,
      createdTime: '2026-09-05T05:00:00+0000',
      campaignId: 'c-unknown',
      fieldData: [{ name: 'full_name', values: ['Called Person'] }],
    },
  ],
  deals: [
    {
      contactPhoneKey: PK_ALL,
      ownerEmail: REP_B,
      ownerName: 'Rep B',
      outcome: 'open',
      pitched: true,
      pitchedDate: '2026-09-05',
      courseCategory: 'Final',
      modifiedTime: new Date('2026-09-11T00:00:00Z'),
    },
    // A second, older pitch on the same lead — the row shows the latest date.
    { contactPhoneKey: PK_ALL, ownerEmail: REP_B, pitched: true, pitchedDate: '2026-08-20', courseCategory: 'FS - 12', outcome: 'lost' },
    {
      contactPhoneKey: PK_WON,
      contactName: 'Winner',
      ownerEmail: REP_B,
      ownerName: 'Rep B',
      outcome: 'won',
      leadSourceKey: 'Meta Ads',
      modifiedTime: new Date('2026-09-14T00:00:00Z'),
      createdAt: new Date('2026-09-01T00:00:00Z'),
    },
  ],
  calls: [
    { phoneKeys: [PK_CALLED], ownerEmail: REP_CALLS },
    { phoneKeys: [PK_CALL_ONLY], ownerEmail: REP_A },
  ],
  campaigns: [{ _id: 'c1', name: 'August Promo' }],
};

const ADMIN = { role: 'admin', ownerEmail: 'admin@focasedu.com' };
const rep = (email) => ({ role: 'sales', ownerEmail: email });

const ROWS = groupLeads(SOURCES);
const byKey = (rows, key) => rows.find((r) => r.phoneKey === key);
const keys = (res) => res.rows.map((r) => r.phoneKey).sort();

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push(`${name}\n    ${err.stack || err.message}`);
  }
}

// ---- grouping --------------------------------------------------------------

check('one row per phoneKey; call-only numbers are not leads', () => {
  assert.deepStrictEqual(ROWS.map((r) => r.phoneKey).sort(), [PK_ALL, PK_FRESH, PK_CALLED, PK_WON].sort());
});

check('a merged row takes the task name, owner and the deal state', () => {
  const r = byKey(ROWS, PK_ALL);
  assert.strictEqual(r.name, 'Asha Patel');
  assert.strictEqual(r.ownerEmail, REP_A);
  assert.strictEqual(r.state, 'pipeline');
  assert.strictEqual(r.source, 'Web form');
  assert.deepStrictEqual(r.counts, { tasks: 1, forms: 2, deals: 2 });
});

check('next follow-up is the earliest OPEN due date', () => {
  assert.strictEqual(byKey(ROWS, PK_ALL).nextFollowUp, '2026-09-15');
  assert.strictEqual(byKey(ROWS, PK_FRESH).nextFollowUp, null);
});

check('created is the earliest record; last activity the newest', () => {
  const r = byKey(ROWS, PK_ALL);
  assert.strictEqual(new Date(r.createdAt).toISOString(), '2026-08-29T05:00:00.000Z');
  assert.strictEqual(new Date(r.lastActivity).toISOString(), '2026-09-12T08:00:00.000Z');
});

check('campaign resolves to the Meta campaign name, else the raw UTM / id', () => {
  assert.strictEqual(byKey(ROWS, PK_FRESH).campaign, 'sept-raw');
  assert.strictEqual(byKey(ROWS, PK_CALLED).campaign, 'c-unknown');
  assert.strictEqual(byKey(ROWS, PK_WON).campaign, null);
});

check('unassigned only when no task, deal or call owner exists', () => {
  assert.strictEqual(byKey(ROWS, PK_FRESH).unassigned, true);
  assert.strictEqual(byKey(ROWS, PK_CALLED).unassigned, false);
  assert.strictEqual(byKey(ROWS, PK_ALL).unassigned, false);
});

// ---- scope -----------------------------------------------------------------

check('pitch rolls up per lead: any pitched deal, latest date, every course', () => {
  const r = byKey(ROWS, PK_ALL);
  assert.strictEqual(r.pitched, true);
  assert.strictEqual(r.pitchedDate, '2026-09-05');
  assert.deepStrictEqual(r.courses, ['Final', 'FS - 12']);
  const w = byKey(ROWS, PK_WON);
  assert.strictEqual(w.pitched, false);
  assert.strictEqual(w.pitchedDate, null);
  assert.deepStrictEqual(w.courses, []);
  assert.strictEqual(byKey(ROWS, PK_FRESH).pitched, false); // no deals at all
});

check('pitched with no Pitched Date: the deal created day (IST) stands in, flagged', () => {
  const { groupLeads: group } = require('../services/leadList');
  const rows = group({
    ...SOURCES,
    deals: [
      { contactPhoneKey: '9111111111', ownerEmail: REP_A, outcome: 'open', pitched: true, pitchedDate: null, createdTime: new Date('2026-11-30T20:00:00Z') },
      // Same day as a real date on another deal: the real date wins the flag.
      { contactPhoneKey: '9222222222', ownerEmail: REP_A, outcome: 'open', pitched: true, pitchedDate: null, createdTime: new Date('2026-12-02T05:00:00Z') },
      { contactPhoneKey: '9222222222', ownerEmail: REP_A, outcome: 'open', pitched: true, pitchedDate: '2026-12-02' },
    ],
  });
  const a = byKey(rows, '9111111111');
  assert.strictEqual(a.pitchedDate, '2026-12-01', '30 Nov 20:00 UTC is 1 Dec in IST');
  assert.strictEqual(a.pitchedDateAssumed, true);
  assert.strictEqual(byKey(rows, '9222222222').pitchedDateAssumed, false);
  // …and the Pitched-date filter finds it.
  assert.ok(keys(selectRows(rows, { pitchedFrom: '2026-12-01', pitchedTo: '2026-12-01' }, ADMIN)).includes('9111111111'));
});

check('pitched filter: yes / no / junk ignored', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { pitched: 'yes' }, ADMIN)), [PK_ALL]);
  const no = keys(selectRows(ROWS, { pitched: 'no' }, ADMIN));
  assert.ok(!no.includes(PK_ALL) && no.includes(PK_WON) && no.includes(PK_FRESH));
  assert.strictEqual(selectRows(ROWS, { pitched: 'maybe' }, ADMIN).total, selectRows(ROWS, {}, ADMIN).total);
});

check('pitched date range: inclusive, latest date, dateless leads excluded', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { pitchedFrom: '2026-09-05' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { pitchedTo: '2026-09-05' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { pitchedFrom: '2026-09-06' }, ADMIN)), []);
  // Only the latest pitch date counts — the older 2026-08-20 pitch does not match.
  assert.deepStrictEqual(keys(selectRows(ROWS, { pitchedFrom: '2026-08-01', pitchedTo: '2026-08-31' }, ADMIN)), []);
  // A malformed date is ignored rather than filtering everything out.
  assert.strictEqual(selectRows(ROWS, { pitchedFrom: 'yesterday' }, ADMIN).total, selectRows(ROWS, {}, ADMIN).total);
});

check('course filter: any of the lead\'s courses, or __none', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { course: 'FS - 12' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { course: 'Final' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { course: 'Intermediate - WB' }, ADMIN)), []);
  assert.ok(!keys(selectRows(ROWS, { course: '__none' }, ADMIN)).includes(PK_ALL));
});

check('pitch facets count the scoped rows', () => {
  const all = selectRows(ROWS, {}, ADMIN);
  assert.strictEqual(all.facets.byPitched.yes, 1);
  assert.strictEqual(all.facets.byPitched.yes + all.facets.byPitched.no, all.facets.total);
  assert.deepStrictEqual(all.facets.courses, [{ name: 'Final', count: 1 }, { name: 'FS - 12', count: 1 }]);
  assert.strictEqual(all.facets.noCourse, all.facets.total - 1);
  // A rep who owns none of the pitched leads sees no pitch facets.
  const a = selectRows(ROWS, {}, rep(REP_A));
  assert.strictEqual(a.facets.byPitched.yes, a.rows.filter((r) => r.pitched).length);
});

check('admin sees every lead, with owner facets', () => {
  const res = selectRows(ROWS, {}, ADMIN);
  assert.strictEqual(res.total, 4);
  assert.ok(res.facets.owners.length >= 2);
});

check('a rep sees their own leads plus unassigned ones, never a colleague\'s', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, {}, rep(REP_A))), [PK_ALL, PK_FRESH].sort());
  assert.deepStrictEqual(keys(selectRows(ROWS, {}, rep(REP_B))), [PK_ALL, PK_FRESH, PK_WON].sort());
  assert.deepStrictEqual(keys(selectRows(ROWS, {}, rep(REP_CALLS))), [PK_CALLED, PK_FRESH].sort());
});

check('a rep with no ownerEmail sees only unassigned leads', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, {}, { role: 'sales', ownerEmail: '' })), [PK_FRESH]);
});

check('a rep cannot widen scope with ?owner=, and gets no owner facet', () => {
  const res = selectRows(ROWS, { owner: REP_B }, rep(REP_A));
  assert.deepStrictEqual(keys(res), [PK_ALL, PK_FRESH].sort());
  assert.deepStrictEqual(res.facets.owners, []);
});

check('internal owner sets never leave the service', () => {
  selectRows(ROWS, {}, ADMIN).rows.forEach((r) => assert.ok(!('_owners' in r)));
});

// ---- filters, sort, page ---------------------------------------------------

check('filters: status, source, owner, unassigned', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { status: 'won' }, ADMIN)), [PK_WON]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { source: 'Meta Ads' }, ADMIN)), [PK_WON]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { owner: REP_CALLS }, ADMIN)), [PK_CALLED]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { unassigned: '1' }, ADMIN)), [PK_FRESH]);
});

check('search matches name or phone digits', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { q: 'asha' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { q: '00002' }, ADMIN)), [PK_FRESH]);
});

check('created date range is inclusive, in IST days', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { from: '2026-09-05', to: '2026-09-18' }, ADMIN)), [PK_CALLED, PK_FRESH].sort());
});

check('sorts by next follow-up with blanks last, and pages', () => {
  const res = selectRows(ROWS, { sort: 'nextFollowUp', limit: '2', page: '1' }, ADMIN);
  assert.strictEqual(res.rows[0].phoneKey, PK_ALL);
  assert.strictEqual(res.rows.length, 2);
  assert.strictEqual(res.total, 4);
  assert.strictEqual(selectRows(ROWS, { limit: '2', page: '3' }, ADMIN).rows.length, 0);
});

check('default sort is newest activity first', () => {
  const res = selectRows(ROWS, {}, ADMIN);
  assert.strictEqual(res.rows[0].phoneKey, PK_FRESH);
});

// ---- funnel stage ----------------------------------------------------------

// Form-only leads, so only calls and deals can move the stage.
const form = (phoneKey) => ({ phoneKey, name: phoneKey, createdAt: new Date('2026-09-01T00:00:00Z') });
const PK_31S = '9100000001';
const PK_30S = '9100000002';
const PK_SHORT_THEN_LONG = '9100000003';
const PK_LOST = '9100000004';
const PK_NO_LEAD = '9100000005';
const STAGE_ROWS = groupLeads({
  tasks: [],
  webLeads: [PK_31S, PK_30S, PK_SHORT_THEN_LONG, PK_LOST].map(form),
  metaLeads: [],
  deals: [{ contactPhoneKey: PK_LOST, outcome: 'lost' }],
  calls: [
    { phoneKeys: [PK_31S], duration: 31 },
    { phoneKeys: [PK_30S], duration: 30, ownerEmail: REP_A },
    { phoneKeys: [PK_SHORT_THEN_LONG], duration: 5 },
    { phoneKeys: [PK_SHORT_THEN_LONG], duration: 180 },
    { phoneKeys: [PK_NO_LEAD], duration: 600 },
  ],
  campaigns: [],
});

check('stage: form only is mql, open deal sql, won deal closed', () => {
  assert.strictEqual(byKey(ROWS, PK_FRESH).stage, 'mql');
  assert.strictEqual(byKey(ROWS, PK_CALLED).stage, 'mql'); // a call with no duration
  assert.strictEqual(byKey(ROWS, PK_ALL).stage, 'sql');
  assert.strictEqual(byKey(ROWS, PK_WON).stage, 'closed');
});

check('stage: a call must run strictly over 30s to make an sql', () => {
  assert.strictEqual(byKey(STAGE_ROWS, PK_31S).stage, 'sql');
  assert.strictEqual(byKey(STAGE_ROWS, PK_30S).stage, 'mql');
});

check('stage: a short first call does not block a later long one', () => {
  assert.strictEqual(byKey(STAGE_ROWS, PK_SHORT_THEN_LONG).stage, 'sql');
});

check('stage: a lost deal stays sql', () => {
  assert.strictEqual(byKey(STAGE_ROWS, PK_LOST).stage, 'sql');
});

// A Bigin contact alone is a lead (an MQL); a Bigin-logged call over 30s makes it
// an SQL even when TeleCMI measured the leg shorter.
const PK_CONTACT = '9200000001';
const PK_CONTACT_CALLED = '9200000002';
const CONTACT_ROWS = groupLeads({
  tasks: [],
  webLeads: [],
  metaLeads: [],
  deals: [],
  calls: [
    { phoneKeys: [PK_CONTACT_CALLED], duration: 12, biginDurationSec: 45 },
    { phoneKeys: [PK_CONTACT], duration: 90, biginDurationSec: 20 },
  ],
  campaigns: [],
  contacts: [
    { phoneKeys: [PK_CONTACT], name: 'New Contact', leadSource: 'Instagram', ownerEmail: REP_A, ownerName: 'Rep A', createdTime: new Date('2026-09-26T08:00:00Z') },
    { phoneKeys: [PK_CONTACT_CALLED], name: 'Called Contact', leadSource: 'Facebook', createdTime: new Date('2026-09-25T08:00:00Z') },
  ],
});

check('contact: a Bigin contact alone is a lead row with its source and owner', () => {
  const row = byKey(CONTACT_ROWS, PK_CONTACT);
  assert.strictEqual(row.name, 'New Contact');
  assert.strictEqual(row.source, 'Instagram');
  assert.strictEqual(row.ownerEmail, REP_A);
  assert.strictEqual(row.unassigned, false);
  assert.strictEqual(row.createdAt.toISOString(), '2026-09-26T08:00:00.000Z');
});

check('contact: Bigin call duration decides sql over TeleCMI duration', () => {
  assert.strictEqual(byKey(CONTACT_ROWS, PK_CONTACT).stage, 'mql'); // Bigin 20s
  assert.strictEqual(byKey(CONTACT_ROWS, PK_CONTACT_CALLED).stage, 'sql'); // Bigin 45s
});

check('stage: an unowned qualifying call leaves the lead unassigned; a call alone is no lead', () => {
  assert.strictEqual(byKey(STAGE_ROWS, PK_31S).unassigned, true);
  assert.strictEqual(byKey(STAGE_ROWS, PK_NO_LEAD), undefined);
});

check('stage filter and byStage facet', () => {
  assert.deepStrictEqual(keys(selectRows(ROWS, { stage: 'sql' }, ADMIN)), [PK_ALL]);
  assert.deepStrictEqual(keys(selectRows(ROWS, { stage: 'closed' }, ADMIN)), [PK_WON]);
  assert.strictEqual(selectRows(ROWS, { stage: 'bogus' }, ADMIN).total, 4);
  assert.deepStrictEqual(selectRows(ROWS, {}, ADMIN).facets.byStage, { mql: 2, sql: 1, closed: 1 });
});

// ---- AI pitch review: tags and filters -------------------------------------

{
  const deal = (zohoId, key, outcome, pitched = true) => ({
    zohoId, contactPhoneKey: key, contactName: `Lead ${key}`, outcome, pitched, stage: outcome,
  });
  const review = (dealZohoId, pitchCompletion, leadTemperature, reviewedAt) => ({
    dealZohoId, pitchCompletion, leadTemperature, scriptAdherence: 50, reviewedAt: new Date(reviewedAt),
  });
  const rows = groupLeads({
    tasks: [], webLeads: [], metaLeads: [], calls: [], campaigns: [], contacts: [],
    deals: [
      deal('d1', '9100000001', 'open'), // open, reviewed earlier
      deal('d2', '9100000001', 'lost'), // lost, reviewed later: the open deal still wins
      deal('d3', '9100000002', 'open'), // pitched, never reviewed
      deal('d4', '9100000003', 'open', false), // not pitched: never due a review
      deal('d5', '9100000004', 'lost'),
      deal('d6', '9100000004', 'lost'), // two closed deals: the newest review wins
      deal('d7', '9100000005', 'open'), // reviewed, no temperature (insufficient evidence)
      deal('d8', '9100000006', 'won'), // pitched, closed with sale, never reviewed
      deal('d9', '9100000006', 'lost'), //   …a lost deal beside it: won still wins
      deal('d10', '9100000007', 'lost'), // pitched, closed without sale, never reviewed
      deal('d11', '9100000008', 'open'), // open and Hot
      deal('d12', '9100000009', 'won'), // won, its review said Hot: no temperature any more
      deal('d13', '9100000010', 'lost'), // lost and reviewed…
      deal('d15', '9100000011', 'open'), // open, ready to close
      deal('d16', '9100000012', 'open'), // a value this version does not know
      deal('d14', '9100000010', 'open'), //   …with a new open deal still waiting for its review
    ],
    reviews: [
      review('d1', 'incomplete', 'warm', '2026-12-01'),
      review('d2', 'complete', 'hot', '2026-12-10'),
      review('d5', 'partial', 'cold', '2026-12-01'),
      review('d6', 'complete', 'hot', '2026-12-10'),
      review('d7', 'unverified', null, '2026-12-10'),
      review('d11', 'partial', 'hot', '2026-12-10'),
      review('d12', 'partial', 'hot', '2026-12-10'),
      review('d13', 'partial', 'warm', '2026-12-10'),
      review('d15', 'partial', 'ready_to_close', '2026-12-10'),
      review('d16', 'partial', 'boiling', '2026-12-10'),
      review('d999', 'complete', 'hot', '2026-12-10'), // a review whose deal is gone
    ],
  });
  const row = (k) => byKey(rows, k);

  check('pitch review: an open deal\'s review beats a newer closed one', () => {
    assert.deepStrictEqual(row('9100000001').pitchReview, { result: 'incomplete', temperature: 'warm', score: 50, dealOpen: true });
  });
  check('pitch review: among closed deals the newest review wins', () => {
    assert.strictEqual(row('9100000004').pitchReview.result, 'complete');
  });
  check('temperature: only an open deal has one', () => {
    assert.strictEqual(row('9100000008').pitchReview.temperature, 'hot');
    for (const k of ['9100000004', '9100000009', '9100000010']) assert.strictEqual(row(k).pitchReview.temperature, null);
  });
  check('pitch review: none → null (pitched or not); an orphan review attaches nowhere', () => {
    assert.strictEqual(row('9100000002').pitchReview, null);
    assert.strictEqual(row('9100000003').pitchReview, null);
    assert.strictEqual(rows.length, 12);
  });
  check('pitch review: older callers without reviews still work', () => {
    assert.strictEqual(byKey(ROWS, PK_ALL).pitchReview, null);
  });
  check('filter: pitch result and lead temperature', () => {
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: 'incomplete' }, ADMIN)), ['9100000001']);
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: 'complete' }, ADMIN)), ['9100000004']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: 'hot' }, ADMIN)), ['9100000008']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: 'warm' }, ADMIN)), ['9100000001']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: 'ready_to_close' }, ADMIN)), ['9100000011']);
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: 'incomplete', temperature: 'hot' }, ADMIN)), []);
  });
  check('filter: "__none" means pitched with no verdict (all buckets) — never unpitched leads', () => {
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: '__none' }, ADMIN)).sort(), ['9100000002', '9100000006', '9100000007']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: '__none' }, ADMIN)).sort(), ['9100000002', '9100000004', '9100000005', '9100000006', '9100000007', '9100000009', '9100000010', '9100000012']);
  });
  check('filter: not-reviewed buckets split by deal — open (pending), won, lost', () => {
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: '__pending' }, ADMIN)), ['9100000002']);
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: '__won' }, ADMIN)), ['9100000006']);
    assert.deepStrictEqual(keys(selectRows(rows, { pitchResult: '__lost' }, ADMIN)), ['9100000007']);
    // A reviewed lead never falls in a bucket, even with its deal lost.
    assert.ok(!keys(selectRows(rows, { pitchResult: '__lost' }, ADMIN)).includes('9100000004'));
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: '__pending' }, ADMIN)).sort(), ['9100000002', '9100000010']);
    // Reviewed, but no temperature could be set: its own bucket, not "on the way".
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: '__unclear' }, ADMIN)).sort(), ['9100000005', '9100000012']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: '__won' }, ADMIN)).sort(), ['9100000006', '9100000009']);
    assert.deepStrictEqual(keys(selectRows(rows, { temperature: '__lost' }, ADMIN)).sort(), ['9100000004', '9100000007']);
  });
  check('pitchedDealState: open beats won beats lost; null when not pitched', () => {
    assert.strictEqual(row('9100000001').pitchedDealState, 'open');
    assert.strictEqual(row('9100000006').pitchedDealState, 'won');
    assert.strictEqual(row('9100000007').pitchedDealState, 'lost');
    assert.strictEqual(row('9100000003').pitchedDealState, null);
  });
  check('filter: unknown values are ignored', () => {
    const all = selectRows(rows, {}, ADMIN).total;
    assert.strictEqual(selectRows(rows, { pitchResult: 'great' }, ADMIN).total, all);
    assert.strictEqual(selectRows(rows, { temperature: 'boiling' }, ADMIN).total, all);
    assert.strictEqual(selectRows(rows, { temperature: { $ne: 1 } }, ADMIN).total, all);
  });
  check('facets: counts per verdict, before filtering', () => {
    const f = selectRows(rows, { temperature: 'hot' }, ADMIN).facets;
    assert.deepStrictEqual(f.byPitchResult, {
      complete: 1, partial: 5, incomplete: 1, unverified: 1, __pending: 1, __won: 1, __lost: 1, __unclear: 0, __none: 3,
    });
    assert.deepStrictEqual(f.byTemperature, {
      hot: 1, ready_to_close: 1, warm: 1, cold: 0, __pending: 2, __won: 2, __lost: 2, __unclear: 2, __none: 8,
    });
  });
}

if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed\n`);
  failures.forEach((f) => console.error(`  ✗ ${f}\n`));
  process.exit(1);
}
console.log(`${passed} lead-list tests passed.`);
