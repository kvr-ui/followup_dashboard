// The Pitches dashboard (admin): every deal marked Pitched in Bigin, who pitched
// it, when, and which course — rolled up per rep and per course.
//
// "Pitched" is Bigin's Pitched checkbox on a deal; the pitch belongs to the
// deal's owner. Dates are Bigin's Pitched Date — a calendar day (YYYY-MM-DD,
// IST), so a range is a plain string compare with both ends inclusive.
//
// A deal ticked Pitched with no Pitched Date (Bigin doesn't require one) still
// counts: on the day the deal was created in Bigin (see pitchDay.js), flagged
// `dateAssumed` so the page can say so. Only a deal with neither date (none in
// practice) is left out of a range — and reported in `undatedOutsideRange`.
//
// Rep and course filters narrow everything below the filter bar; `options`
// (the dropdown values) come from the date range alone, so picking one rep
// never empties the other choices.
//
// SCOPE: an admin sees every rep. A rep sees only deals they own — the owner
// filter is pinned to their ownerEmail server-side whatever the query says, the
// rep list holds only them, and unassigned deals are not theirs to see. A rep
// with no ownerEmail sees nothing.

const Deal = require('../../calls/models/Deal');
const { pitchDay } = require('./pitchDay');
const User = require('../../../models/User');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NO_COURSE = '__none';
const UNASSIGNED = '__unassigned';

const lower = (v) => String(v || '').trim().toLowerCase();

function isDay(v) {
  if (!DAY.test(String(v || ''))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Validate the query. Returns { error } or the normalised filters. */
function parseQuery(q = {}) {
  const from = q.from ? String(q.from) : '';
  const to = q.to ? String(q.to) : '';
  if (from && !isDay(from)) return { error: 'from must be a date (YYYY-MM-DD)' };
  if (to && !isDay(to)) return { error: 'to must be a date (YYYY-MM-DD)' };
  if (from && to && from > to) return { error: '"from" is after "to"' };
  const owner = typeof q.owner === 'string' ? lower(q.owner) : '';
  const course = typeof q.course === 'string' ? q.course.trim() : '';
  return { from, to, owner, course };
}

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

/**
 * The pure roll-up — no DB. Exported for tests.
 *
 * @param deals  pitched deals: { zohoId, name, contactName, contactPhoneKey,
 *               ownerEmail, ownerName, pitchedDate, courseCategory, stage,
 *               outcome, amount }
 * @param users  dashboard sales users: { name, ownerEmail } — a rep with no
 *               pitch in the range still gets a row (zero is information)
 */
function summarize(deals, users, { from = '', to = '', owner = '', course = '' } = {}) {
  const ranged = !!(from || to);
  const inRange = (d) => {
    if (!d._day) return !ranged;
    if (from && d._day < from) return false;
    if (to && d._day > to) return false;
    return true;
  };
  const ownerKey = (d) => lower(d.ownerEmail) || UNASSIGNED;
  const courseKey = (d) => d.courseCategory || NO_COURSE;

  const pitched = deals
    .filter((d) => d.pitched !== false)
    .map((d) => {
      const { day, assumed } = pitchDay(d);
      return { ...d, _day: day, _assumed: assumed };
    });
  const window = pitched.filter(inRange);
  const undatedOutsideRange = ranged ? pitched.filter((d) => !d._day).length : 0;

  // Dropdown values: from the date range only.
  const names = new Map(); // ownerKey -> display name
  for (const u of users) if (u.ownerEmail) names.set(lower(u.ownerEmail), u.name || u.ownerEmail);
  for (const d of window) {
    const k = ownerKey(d);
    if (!names.has(k)) names.set(k, k === UNASSIGNED ? 'Unassigned' : d.ownerName || d.ownerEmail);
  }
  const courseNames = [...new Set(window.map((d) => d.courseCategory).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );

  const rows = window.filter(
    (d) => (!owner || ownerKey(d) === owner) && (!course || courseKey(d) === course)
  );

  // Per rep. Every dashboard rep appears (unless a rep/course filter narrows it).
  const reps = new Map();
  const repRow = (k) => {
    if (!reps.has(k)) {
      reps.set(k, {
        ownerEmail: k === UNASSIGNED ? null : k,
        ownerName: names.get(k) || k,
        pitches: 0,
        leads: new Set(),
        won: 0,
        lost: 0,
        open: 0,
        courses: {},
        noCourse: 0,
        lastPitchedDate: null,
      });
    }
    return reps.get(k);
  };
  if (!owner && !course) for (const u of users) if (u.ownerEmail) repRow(lower(u.ownerEmail));
  if (owner) repRow(owner);

  const byCourse = new Map();
  const leads = new Set();
  let won = 0;
  let lost = 0;
  for (const d of rows) {
    const r = repRow(ownerKey(d));
    r.pitches += 1;
    if (d.contactPhoneKey) r.leads.add(d.contactPhoneKey);
    if (d.contactPhoneKey) leads.add(d.contactPhoneKey);
    const outcome = d.outcome === 'won' || d.outcome === 'lost' ? d.outcome : 'open';
    r[outcome] += 1;
    if (outcome === 'won') won += 1;
    if (outcome === 'lost') lost += 1;
    if (d.courseCategory) r.courses[d.courseCategory] = (r.courses[d.courseCategory] || 0) + 1;
    else r.noCourse += 1;
    if (d._day && (!r.lastPitchedDate || d._day > r.lastPitchedDate)) r.lastPitchedDate = d._day;

    const c = courseKey(d);
    if (!byCourse.has(c)) byCourse.set(c, { course: d.courseCategory || null, pitches: 0, won: 0, leads: new Set() });
    const cr = byCourse.get(c);
    cr.pitches += 1;
    if (outcome === 'won') cr.won += 1;
    if (d.contactPhoneKey) cr.leads.add(d.contactPhoneKey);
  }

  const byOwner = [...reps.values()]
    .map((r) => ({ ...r, leads: r.leads.size, conversion: pct(r.won, r.pitches) }))
    .sort((a, b) => b.pitches - a.pitches || a.ownerName.localeCompare(b.ownerName));

  const courses = [...byCourse.values()]
    .map((c) => ({
      course: c.course,
      pitches: c.pitches,
      leads: c.leads.size,
      won: c.won,
      share: pct(c.pitches, rows.length),
      conversion: pct(c.won, c.pitches),
    }))
    // Biggest first; "no course" always last.
    .sort((a, b) => (a.course === null) - (b.course === null) || b.pitches - a.pitches || String(a.course).localeCompare(String(b.course)));

  // Newest pitch first; dateless ones (all-time view only) at the end.
  const list = rows
    .map((d) => ({
      zohoId: d.zohoId,
      name: d.name || null,
      contactName: d.contactName || null,
      phoneKey: d.contactPhoneKey || null,
      ownerEmail: d.ownerEmail || null,
      ownerName: d.ownerName || null,
      pitchedDate: d.pitchedDate || null, // as entered in Bigin
      day: d._day || null, // the day it counts on
      dateAssumed: d._assumed, // true: no Pitched Date — the deal's created day
      courseCategory: d.courseCategory || null,
      stage: d.stage || null,
      outcome: d.outcome || 'open',
      amount: d.amount ?? null,
    }))
    .sort(
      (a, b) =>
        (b.day || '').localeCompare(a.day || '') ||
        String(a.contactName || '').localeCompare(String(b.contactName || ''))
    );

  return {
    range: { from: from || null, to: to || null },
    filters: { owner: owner || null, course: course || null },
    totals: {
      pitches: rows.length,
      leads: leads.size,
      reps: byOwner.filter((r) => r.pitches > 0 && r.ownerEmail).length,
      won,
      lost,
      open: rows.length - won - lost,
      conversion: pct(won, rows.length),
      // Ticked Pitched with no Pitched Date: counted on the deal's created day.
      noPitchedDate: rows.filter((d) => d._assumed).length,
      undated: rows.filter((d) => !d._day).length,
      undatedOutsideRange,
    },
    byOwner,
    courses,
    courseNames,
    options: {
      owners: [...names.entries()]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => (a.value === UNASSIGNED) - (b.value === UNASSIGNED) || a.label.localeCompare(b.label)),
      courses: courseNames,
    },
    rows: list,
  };
}

const isAdmin = (user) => !!user && user.role === 'admin';
// Lazy: keeps summarize() (and its tests) free of the model layer.
const completionByDeal = (ids) => require('../pitchReview/service').completionByDeal(ids);
const escapeRegex = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function buildPitchReport(query, user) {
  const f = parseQuery(query);
  if (f.error) return { status: 400, body: { success: false, message: f.error } };

  const admin = isAdmin(user);
  const own = lower(user && user.ownerEmail);
  if (!admin) {
    // Whatever the query asked for: their own pitches only.
    f.owner = own;
    if (!own) {
      return {
        status: 200,
        body: { success: true, scope: 'own', ...summarize([], [], { ...f, owner: '' }), byOwner: [] },
      };
    }
  }

  // A rep's deals are read case-insensitively: Bigin's emails are not always
  // lower-case, and the roll-up compares them lower-cased.
  const dealFilter = admin
    ? { pitched: true }
    : { pitched: true, ownerEmail: { $regex: `^${escapeRegex(own)}$`, $options: 'i' } };
  const userFilter = admin
    ? { role: 'sales', ownerEmail: { $ne: null } }
    : { _id: user._id };

  const [deals, users] = await Promise.all([
    Deal.find(
      dealFilter,
      {
        zohoId: 1,
        name: 1,
        contactName: 1,
        contactPhoneKey: 1,
        ownerEmail: 1,
        ownerName: 1,
        pitched: 1,
        pitchedDate: 1,
        createdTime: 1,
        createdAt: 1,
        courseCategory: 1,
        stage: 1,
        outcome: 1,
        amount: 1,
      }
    ).lean(),
    User.find(userFilter, { name: 1, ownerEmail: 1 }).lean(),
  ]);

  const report = summarize(deals, users, f);
  // The AI pitch review's flag per row. A lookup failure must not cost the
  // report — the rows simply show no flag.
  try {
    const flags = await completionByDeal(report.rows.map((r) => r.zohoId));
    for (const r of report.rows) {
      const hit = flags.get(r.zohoId);
      r.pitchCompletion = hit ? hit.pitchCompletion : null;
      r.scriptAdherence = hit ? hit.scriptAdherence ?? null : null;
      // A closed deal has no lead temperature.
      const closed = r.outcome === 'won' || r.outcome === 'lost';
      r.leadTemperature = hit && !closed ? hit.leadTemperature || null : null;
    }
  } catch (err) {
    console.warn('[pitch report] pitch review flags unavailable:', err.message);
  }

  return {
    status: 200,
    body: { success: true, scope: admin ? 'all' : 'own', ...report },
  };
}

module.exports = { buildPitchReport, summarize, parseQuery, NO_COURSE, UNASSIGNED };
