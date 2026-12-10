// The Pitches dashboard: the roll-up (pure) and GET /api/deals/pitch-report over
// real HTTP — above all, that a rep only ever sees their own pitches.

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const { install, query, USERS } = require('./fakeBigin');
install();
const User = require('../../../../models/User');
const Deal = require('../../../calls/models/Deal');
const { SECRET } = require('../../../../middleware/auth');
const { summarize, parseQuery } = require('../pitchReport');

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const deal = (zohoId, extra) => ({
  zohoId,
  name: `Deal ${zohoId}`,
  contactName: `Lead ${zohoId}`,
  contactPhoneKey: `90000000${zohoId.padStart(2, '0')}`,
  pitched: true,
  outcome: 'open',
  stage: 'In Progress',
  ...extra,
});

const REPS = [
  { _id: 'u1', name: 'Rep', ownerEmail: 'rep@focas.com', role: 'sales' },
  { _id: 'u2', name: 'Other', ownerEmail: 'other@focas.com', role: 'sales' },
  { _id: 'u9', name: 'Idle', ownerEmail: 'idle@focas.com', role: 'sales' },
];

const DEALS = [
  deal('1', { ownerEmail: 'rep@focas.com', ownerName: 'Rep', pitchedDate: '2026-12-03', courseCategory: 'FS - 11' }),
  deal('2', { ownerEmail: 'REP@FOCAS.COM', ownerName: 'Rep', pitchedDate: '2026-12-10', courseCategory: 'FS - 11', outcome: 'won' }),
  deal('3', { ownerEmail: 'rep@focas.com', ownerName: 'Rep', pitchedDate: '2026-11-30', courseCategory: 'Final', outcome: 'lost' }),
  deal('4', { ownerEmail: 'other@focas.com', ownerName: 'Other', pitchedDate: '2026-12-01', courseCategory: 'Final' }),
  deal('5', { ownerEmail: 'other@focas.com', ownerName: 'Other', pitchedDate: null, courseCategory: 'F2F - Intermediate' }),
  deal('6', { ownerEmail: null, ownerName: null, pitchedDate: '2026-12-05', courseCategory: null }),
  // Same lead pitched twice by Rep (two deals) — one lead, two pitches.
  deal('7', { ownerEmail: 'rep@focas.com', ownerName: 'Rep', pitchedDate: '2026-12-04', courseCategory: null, contactPhoneKey: '9000000001' }),
];

const DEC = { from: '2026-12-01', to: '2026-12-31' };
const byEmail = (res, email) => res.byOwner.find((r) => r.ownerEmail === email);

// -----------------------------------------------------------------------------
// parseQuery
// -----------------------------------------------------------------------------

test('query: valid dates pass; bad, impossible and reversed ranges are refused', () => {
  assert.deepEqual(parseQuery({ from: '2026-12-01', to: '2026-12-31' }).error, undefined);
  assert.deepEqual(parseQuery({}).error, undefined);
  for (const bad of ['2026-13-01', '2026-02-30', '01/12/2026', 'today', '2026-12-1']) {
    assert.ok(parseQuery({ from: bad }).error, bad);
    assert.ok(parseQuery({ to: bad }).error, bad);
  }
  assert.match(parseQuery({ from: '2026-12-31', to: '2026-12-01' }).error, /after/);
  // Arrays / objects (?owner[]=x, ?course[$ne]=) are ignored, not trusted.
  assert.equal(parseQuery({ owner: ['a'], course: { $ne: null } }).owner, '');
  assert.equal(parseQuery({ owner: ['a'], course: { $ne: null } }).course, '');
  assert.equal(parseQuery({ owner: ' Rep@Focas.com ' }).owner, 'rep@focas.com');
});

// -----------------------------------------------------------------------------
// summarize — the roll-up
// -----------------------------------------------------------------------------

test('range: both ends inclusive; undated pitches are reported, not hidden', () => {
  const r = summarize(DEALS, REPS, DEC);
  assert.deepEqual(r.rows.map((d) => d.zohoId).sort(), ['1', '2', '4', '6', '7']);
  assert.equal(r.totals.pitches, 5);
  assert.equal(r.totals.undatedOutsideRange, 1);
  assert.equal(r.totals.undated, 0);

  const day = summarize(DEALS, REPS, { from: '2026-12-10', to: '2026-12-10' });
  assert.deepEqual(day.rows.map((d) => d.zohoId), ['2']);
  const nov = summarize(DEALS, REPS, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(nov.rows.map((d) => d.zohoId), ['3']);
});

test('all time (no range) includes undated pitches, listed last', () => {
  const r = summarize(DEALS, REPS, {});
  assert.equal(r.totals.pitches, 7);
  assert.equal(r.totals.undated, 1);
  assert.equal(r.totals.undatedOutsideRange, 0);
  assert.equal(r.rows[r.rows.length - 1].zohoId, '5');
  assert.equal(r.rows[0].pitchedDate, '2026-12-10', 'newest first');
});

test('open-ended ranges: only from, or only to', () => {
  assert.deepEqual(summarize(DEALS, REPS, { from: '2026-12-05' }).rows.map((d) => d.zohoId).sort(), ['2', '6']);
  assert.deepEqual(summarize(DEALS, REPS, { to: '2026-12-01' }).rows.map((d) => d.zohoId).sort(), ['3', '4']);
});

test('per rep: pitches, distinct leads, outcomes, conversion, courses, last pitch', () => {
  const r = summarize(DEALS, REPS, DEC);
  const rep = byEmail(r, 'rep@focas.com');
  // Deals 1, 2 (owner email in capitals — same rep), 7.
  assert.equal(rep.pitches, 3);
  assert.equal(rep.leads, 2, 'deal 7 is the same lead as deal 1');
  assert.deepEqual({ won: rep.won, lost: rep.lost, open: rep.open }, { won: 1, lost: 0, open: 2 });
  assert.equal(rep.conversion, 33.3);
  assert.deepEqual(rep.courses, { 'FS - 11': 2 });
  assert.equal(rep.noCourse, 1);
  assert.equal(rep.lastPitchedDate, '2026-12-10');
  assert.equal(rep.ownerName, 'Rep');
});

test('every dashboard rep gets a row — zero pitches is information', () => {
  const r = summarize(DEALS, REPS, DEC);
  const idle = byEmail(r, 'idle@focas.com');
  assert.deepEqual(
    { pitches: idle.pitches, leads: idle.leads, conversion: idle.conversion, lastPitchedDate: idle.lastPitchedDate },
    { pitches: 0, leads: 0, conversion: null, lastPitchedDate: null }
  );
  // Most pitches first, zero rows last.
  assert.equal(r.byOwner[0].ownerEmail, 'rep@focas.com');
  assert.equal(r.byOwner[r.byOwner.length - 1].pitches, 0);
});

test('deals with no owner roll up as "Unassigned", not dropped', () => {
  const r = summarize(DEALS, REPS, DEC);
  const un = r.byOwner.find((x) => x.ownerEmail === null);
  assert.equal(un.ownerName, 'Unassigned');
  assert.equal(un.pitches, 1);
  assert.equal(r.totals.reps, 2, 'Unassigned is not a rep');
  assert.ok(r.options.owners.some((o) => o.value === '__unassigned'));
  assert.equal(r.options.owners[r.options.owners.length - 1].value, '__unassigned');
});

test('a deal owner who is not a dashboard user still appears, under their Bigin name', () => {
  const r = summarize([deal('9', { ownerEmail: 'left@focas.com', ownerName: 'Left Co', pitchedDate: '2026-12-02' })], REPS, DEC);
  assert.equal(byEmail(r, 'left@focas.com').ownerName, 'Left Co');
});

test('per course: counts, share, conversion; "no course" last', () => {
  const r = summarize(DEALS, REPS, DEC);
  assert.deepEqual(
    r.courses.map((c) => [c.course, c.pitches, c.won, c.share]),
    [
      ['FS - 11', 2, 1, 40],
      ['Final', 1, 0, 20],
      [null, 2, 0, 40],
    ]
  );
  assert.deepEqual(r.courseNames, ['Final', 'FS - 11']);
});

test('rep filter narrows everything; options still list everyone in range', () => {
  const r = summarize(DEALS, REPS, { ...DEC, owner: 'rep@focas.com' });
  assert.equal(r.totals.pitches, 3);
  assert.deepEqual(r.byOwner.map((x) => x.ownerEmail), ['rep@focas.com']);
  assert.ok(r.options.owners.length >= 4, 'dropdown keeps every rep');
  assert.deepEqual(r.options.courses, ['Final', 'FS - 11']);
});

test('course filter, including "no course"', () => {
  assert.deepEqual(summarize(DEALS, REPS, { ...DEC, course: 'Final' }).rows.map((d) => d.zohoId), ['4']);
  assert.deepEqual(summarize(DEALS, REPS, { ...DEC, course: '__none' }).rows.map((d) => d.zohoId).sort(), ['6', '7']);
  const none = summarize(DEALS, REPS, { ...DEC, course: 'Nope' });
  assert.equal(none.totals.pitches, 0);
  assert.equal(none.totals.conversion, null, 'no divide-by-zero');
});

test('a rep filter for someone with no pitches gives their zero row', () => {
  const r = summarize(DEALS, REPS, { ...DEC, owner: 'idle@focas.com' });
  assert.equal(r.totals.pitches, 0);
  assert.deepEqual(r.byOwner.map((x) => [x.ownerEmail, x.pitches]), [['idle@focas.com', 0]]);
});

test('Pitched explicitly false is never counted; nothing at all is fine', () => {
  assert.equal(summarize([deal('1', { pitched: false, pitchedDate: '2026-12-02' })], REPS, DEC).totals.pitches, 0);
  const empty = summarize([], [], {});
  assert.equal(empty.totals.pitches, 0);
  assert.deepEqual(empty.byOwner, []);
  assert.deepEqual(empty.courses, []);
});

// -----------------------------------------------------------------------------
// GET /api/deals/pitch-report — real app, real auth
// -----------------------------------------------------------------------------

// Mongo stand-ins that honour the filters the service sends.
let dealFilters = [];
Deal.find = (filter) => {
  dealFilters.push(filter);
  const re = filter.ownerEmail && filter.ownerEmail.$regex ? new RegExp(filter.ownerEmail.$regex, filter.ownerEmail.$options) : null;
  return query(DEALS.filter((d) => d.pitched === filter.pitched && (!re || re.test(d.ownerEmail || ''))));
};
User.find = (filter) =>
  query(REPS.filter((u) => (filter._id ? u._id === filter._id : u.role === filter.role && u.ownerEmail)));

const PEOPLE = {
  admin: USERS.admin,
  rep: { _id: 'u1', role: 'sales', ownerEmail: 'rep@focas.com', name: 'Rep' },
  repCaps: { _id: 'u1', role: 'sales', ownerEmail: 'REP@focas.com', name: 'Rep' },
  noEmail: { _id: 'u3', role: 'sales', ownerEmail: null, name: 'No Email' },
  tricky: { _id: 'u7', role: 'sales', ownerEmail: 'r.p@focas.com', name: 'Regex' },
};
let current = PEOPLE;
User.findById = (id) => query(Object.values(current).find((u) => u._id === id) || null);

const app = require('../../../../app');
let server;
let baseUrl;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => {
  dealFilters = [];
  current = PEOPLE;
});

async function get(path, user) {
  const headers = user ? { Authorization: `Bearer ${jwt.sign({ sub: user._id }, SECRET, { expiresIn: '1h' })}` } : {};
  const res = await fetch(baseUrl + path, { headers });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('HTTP: no token — 401', async () => {
  assert.equal((await get('/api/deals/pitch-report')).status, 401);
});

test('HTTP: admin sees every rep, unassigned included', async () => {
  const r = await get('/api/deals/pitch-report?from=2026-12-01&to=2026-12-31', PEOPLE.admin);
  assert.equal(r.status, 200);
  assert.equal(r.json.scope, 'all');
  assert.equal(r.json.totals.pitches, 5);
  assert.ok(byEmail(r.json, 'other@focas.com'));
  assert.ok(byEmail(r.json, 'idle@focas.com'));
});

test('HTTP: admin can filter by rep and by course', async () => {
  const r = await get('/api/deals/pitch-report?from=2026-12-01&to=2026-12-31&owner=other@focas.com', PEOPLE.admin);
  assert.equal(r.json.totals.pitches, 1);
  const c = await get('/api/deals/pitch-report?course=__none', PEOPLE.admin);
  assert.deepEqual(c.json.rows.map((d) => d.zohoId).sort(), ['6', '7']);
});

test('HTTP: a rep sees ONLY their own pitches — the owner param cannot widen it', async () => {
  for (const q of ['', '&owner=other@focas.com', '&owner=__unassigned', '&owner[]=other@focas.com']) {
    const r = await get(`/api/deals/pitch-report?from=2026-12-01&to=2026-12-31${q}`, PEOPLE.rep);
    assert.equal(r.status, 200, q);
    assert.equal(r.json.scope, 'own');
    assert.deepEqual(r.json.rows.map((d) => d.zohoId).sort(), ['1', '2', '7'], q);
    assert.deepEqual(r.json.byOwner.map((x) => x.ownerEmail), ['rep@focas.com'], q);
    assert.deepEqual(r.json.options.owners.map((o) => o.value), ['rep@focas.com'], `no other names leak ${q}`);
    assert.ok(!JSON.stringify(r.json).includes('other@focas.com'), `nothing about Other ${q}`);
  }
  // And the database was only ever asked for their deals.
  assert.ok(dealFilters.every((f) => f.ownerEmail && f.ownerEmail.$regex === '^rep@focas\\.com$'));
});

test('HTTP: a rep\'s email in different case still finds their deals', async () => {
  const r = await get('/api/deals/pitch-report', PEOPLE.repCaps);
  assert.deepEqual(r.json.rows.map((d) => d.zohoId).sort(), ['1', '2', '3', '7']);
});

test('HTTP: regex characters in a rep email are literal (r.p does not match rep)', async () => {
  const r = await get('/api/deals/pitch-report', PEOPLE.tricky);
  assert.equal(r.json.totals.pitches, 0);
});

test('HTTP: a rep with no Bigin email sees an empty report, not everyone\'s', async () => {
  const r = await get('/api/deals/pitch-report', PEOPLE.noEmail);
  assert.equal(r.status, 200);
  assert.equal(r.json.totals.pitches, 0);
  assert.deepEqual(r.json.byOwner, []);
  assert.deepEqual(r.json.rows, []);
  assert.equal(dealFilters.length, 0, 'never queried');
});

test('HTTP: bad dates — 400 with a reason', async () => {
  const r = await get('/api/deals/pitch-report?from=2026-12-31&to=2026-12-01', PEOPLE.admin);
  assert.equal(r.status, 400);
  assert.match(r.json.message, /after/);
  assert.equal((await get('/api/deals/pitch-report?from=yesterday', PEOPLE.rep)).status, 400);
});

test('HTTP: a database failure is a clean 500', async () => {
  const real = Deal.find;
  Deal.find = () => ({ lean: () => Promise.reject(new Error('mongo down')) });
  try {
    const r = await get('/api/deals/pitch-report', PEOPLE.admin);
    assert.equal(r.status, 500);
    assert.equal(r.json.message, 'Failed to build the pitch report');
  } finally {
    Deal.find = real;
  }
});

// -----------------------------------------------------------------------------
// Ticked Pitched with no Pitched Date → counts on the deal's created day
// -----------------------------------------------------------------------------

const { pitchDay } = require('../pitchDay');

test('pitchDay: the Pitched Date when set; else the deal created day, in IST', () => {
  assert.deepEqual(pitchDay({ pitchedDate: '2026-12-03', createdTime: new Date('2026-12-10T09:40:12Z') }), { day: '2026-12-03', assumed: false });
  assert.deepEqual(pitchDay({ pitchedDate: null, createdTime: new Date('2026-12-10T09:40:12Z') }), { day: '2026-12-10', assumed: true });
  // 30 Nov 20:00 UTC is already 1 Dec in India.
  assert.deepEqual(pitchDay({ createdTime: '2026-11-30T20:00:00Z' }), { day: '2026-12-01', assumed: true });
  assert.deepEqual(pitchDay({ createdTime: '2026-11-30T18:29:59Z' }), { day: '2026-11-30', assumed: true });
  // Deals stored before createdTime existed: the mirror's createdAt stands in.
  assert.deepEqual(pitchDay({ createdTime: null, createdAt: new Date('2026-12-05T04:00:00Z') }), { day: '2026-12-05', assumed: true });
  // Nothing usable at all.
  assert.deepEqual(pitchDay({}), { day: null, assumed: false });
  assert.deepEqual(pitchDay({ createdTime: 'garbage' }), { day: null, assumed: false });
  assert.deepEqual(pitchDay(null), { day: null, assumed: false });
});

test('a pitched deal with no Pitched Date shows in the range of its created day, flagged', () => {
  const deals = [
    deal('20', { ownerEmail: 'rep@focas.com', pitchedDate: null, createdTime: new Date('2026-12-10T09:40:12Z'), courseCategory: 'FS - 11' }),
    deal('21', { ownerEmail: 'rep@focas.com', pitchedDate: '2026-11-20', createdTime: new Date('2026-12-10T09:40:12Z') }),
  ];
  const dec = summarize(deals, REPS, DEC);
  assert.deepEqual(dec.rows.map((d) => [d.zohoId, d.day, d.dateAssumed, d.pitchedDate]), [['20', '2026-12-10', true, null]]);
  assert.equal(dec.totals.pitches, 1);
  assert.equal(dec.totals.noPitchedDate, 1);
  assert.equal(dec.totals.undatedOutsideRange, 0);
  assert.equal(byEmail(dec, 'rep@focas.com').lastPitchedDate, '2026-12-10');
  // A real Pitched Date always wins over the created day (deal 21 is a November pitch).
  const nov = summarize(deals, REPS, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(nov.rows.map((d) => [d.zohoId, d.dateAssumed]), [['21', false]]);
  // Previous-month view never picks up the dateless December deal.
  assert.ok(!nov.rows.some((d) => d.zohoId === '20'));
});

test('a deal with neither date is still counted under All time, and called out in a range', () => {
  const deals = [deal('30', { ownerEmail: 'rep@focas.com', pitchedDate: null, createdTime: null, createdAt: null })];
  assert.equal(summarize(deals, REPS, {}).totals.pitches, 1);
  assert.equal(summarize(deals, REPS, {}).totals.undated, 1);
  const r = summarize(deals, REPS, DEC);
  assert.equal(r.totals.pitches, 0);
  assert.equal(r.totals.undatedOutsideRange, 1);
});
