// Running campaigns with their daily budget, and month-by-month ad spend per ad
// account — the "what is live and what did it cost" view on the Marketing tab.
//
// Everything is read from the mirror the ads sync keeps (MetaCampaign,
// MetaAdset, MetaInsight); Meta is only asked for the ad accounts' NAMES.
//
// BUDGETS ARE PAISE, SPEND IS RUPEES — the same split as the rest of the ads
// API (see adMetrics SPEND_UNITS / BUDGET_UNITS). A campaign's budget lives on
// the campaign (CBO) or on its ad sets (ABO); for an ABO campaign the daily
// budget shown is the sum over its ACTIVE ad sets, and `budgetLevel` says which.
//
// MONTHLY SPEND comes from the ACCOUNT-level insight rows: Meta's own per-day
// total for each ad account, which includes spend not attached to a campaign.
// Rows synced before several accounts were supported carry the bare entityId
// "account" (no account id); they are reported under `legacy` rather than
// guessed onto an account.

const MetaCampaign = require('../models/MetaCampaign');
const MetaAdset = require('../models/MetaAdset');
const MetaInsight = require('../models/MetaInsight');
const meta = require('./metaClient');
const { istDayKey } = require('../../../utils/dates');

const DAY_MS = 24 * 60 * 60 * 1000;
const LEGACY = 'legacy';

const money = (v) => Math.round((Number(v) || 0) * 100) / 100;

// ---------------------------------------------------------------------------
// Ad account names (cached — they change about never)
// ---------------------------------------------------------------------------

const NAME_TTL_MS = 60 * 60 * 1000;
let accountCache = null;
let accountCacheAt = 0;

/** [{ id, name }] for every configured ad account; the id stands in for a name Meta would not give. */
async function adAccounts() {
  if (accountCache && Date.now() - accountCacheAt < NAME_TTL_MS) return accountCache;
  let info = [];
  try {
    info = await meta.getAdAccountInfo();
  } catch (err) {
    console.warn('[spend] ad account names unavailable:', err.message);
  }
  const byId = new Map(info.map((a) => [String(a.id), a]));
  const list = meta.accountIds().map((id) => ({
    id,
    name: (byId.get(id) && byId.get(id).name) || `Ad account ${id}`,
    currency: (byId.get(id) && byId.get(id).currency) || null,
  }));
  // Only a complete answer is cached, so one failed call is retried next time.
  if (info.length === list.length) {
    accountCache = list;
    accountCacheAt = Date.now();
  }
  return list;
}

// ---------------------------------------------------------------------------
// Running campaigns
// ---------------------------------------------------------------------------

/**
 * The daily budget a campaign actually runs on, in paise.
 * Pure — exported for tests.
 * @returns {{ dailyBudget: number|null, lifetimeBudget: number|null, budgetLevel: 'campaign'|'adset'|null }}
 */
function budgetOf(campaign, activeAdsets) {
  if (campaign.dailyBudget != null || campaign.lifetimeBudget != null) {
    return {
      dailyBudget: campaign.dailyBudget != null ? Number(campaign.dailyBudget) : null,
      lifetimeBudget: campaign.lifetimeBudget != null ? Number(campaign.lifetimeBudget) : null,
      budgetLevel: 'campaign',
    };
  }
  const sets = activeAdsets || [];
  const daily = sets.filter((s) => s.dailyBudget != null);
  const lifetime = sets.filter((s) => s.lifetimeBudget != null);
  if (!daily.length && !lifetime.length) return { dailyBudget: null, lifetimeBudget: null, budgetLevel: null };
  return {
    dailyBudget: daily.length ? daily.reduce((s, a) => s + Number(a.dailyBudget), 0) : null,
    lifetimeBudget: lifetime.length ? lifetime.reduce((s, a) => s + Number(a.lifetimeBudget), 0) : null,
    budgetLevel: 'adset',
  };
}

/**
 * Every campaign Meta reports as ACTIVE right now, with its budget, spend over
 * the last 7 days and month to date. Biggest daily budget first.
 * @param {Date} [now]
 */
async function runningCampaigns(now = new Date()) {
  const today = istDayKey(now);
  const weekFrom = istDayKey(new Date(now.getTime() - 6 * DAY_MS));
  const monthFrom = `${today.slice(0, 7)}-01`;
  const spendFrom = weekFrom < monthFrom ? weekFrom : monthFrom;

  const [campaigns, accounts] = await Promise.all([
    MetaCampaign.find({ effectiveStatus: 'ACTIVE' }).lean(),
    adAccounts(),
  ]);
  const ids = campaigns.map((c) => String(c._id));

  const [adsets, spendRows] = await Promise.all([
    MetaAdset.find(
      { campaignId: { $in: ids }, effectiveStatus: 'ACTIVE' },
      { campaignId: 1, dailyBudget: 1, lifetimeBudget: 1 }
    ).lean(),
    MetaInsight.find(
      { level: 'campaign', entityId: { $in: ids }, dateStart: { $gte: spendFrom, $lte: today } },
      { entityId: 1, dateStart: 1, spend: 1 }
    ).lean(),
  ]);

  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const setsByCampaign = new Map();
  for (const s of adsets) {
    const k = String(s.campaignId);
    if (!setsByCampaign.has(k)) setsByCampaign.set(k, []);
    setsByCampaign.get(k).push(s);
  }
  const spend = new Map(); // id -> { week, month }
  for (const r of spendRows) {
    const k = String(r.entityId);
    if (!spend.has(k)) spend.set(k, { week: 0, month: 0 });
    const e = spend.get(k);
    if (r.dateStart >= weekFrom) e.week += Number(r.spend) || 0;
    if (r.dateStart >= monthFrom) e.month += Number(r.spend) || 0;
  }

  const rows = campaigns
    .map((c) => {
      const id = String(c._id);
      const s = spend.get(id) || { week: 0, month: 0 };
      // A campaign stays ACTIVE when every ad set under it is paused or past its
      // end date — Meta then delivers nothing, so it is flagged and its budget
      // is kept out of the total.
      const activeAdsets = (setsByCampaign.get(id) || []).length;
      return {
        campaignId: id,
        name: c.name,
        accountId: c.accountId || null,
        accountName: c.accountId ? accountName.get(String(c.accountId)) || `Ad account ${c.accountId}` : null,
        objective: c.objective || null,
        ...budgetOf(c, setsByCampaign.get(id)),
        activeAdsets,
        delivering: activeAdsets > 0,
        spendLast7Days: money(s.week),
        spendThisMonth: money(s.month),
        createdTime: c.createdTime || null,
      };
    })
    .sort(
      (a, b) =>
        (b.dailyBudget || 0) - (a.dailyBudget || 0) || String(a.name).localeCompare(String(b.name))
    );

  return {
    asOf: today,
    windows: { last7Days: { from: weekFrom, to: today }, thisMonth: { from: monthFrom, to: today } },
    accounts,
    campaigns: rows,
    totals: {
      count: rows.length,
      delivering: rows.filter((r) => r.delivering).length,
      // Lifetime budgets do not add up into a daily figure, so only daily ones
      // count — and only for campaigns that have an ad set able to spend it.
      dailyBudget: rows.reduce((s, r) => s + (r.delivering ? r.dailyBudget || 0 : 0), 0),
      spendLast7Days: money(rows.reduce((s, r) => s + r.spendLast7Days, 0)),
      spendThisMonth: money(rows.reduce((s, r) => s + r.spendThisMonth, 0)),
    },
  };
}

// ---------------------------------------------------------------------------
// Monthly spend
// ---------------------------------------------------------------------------

/** 'YYYY-MM' of the month `back` months before `month`. Pure. */
function shiftMonth(month, back) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return d.toISOString().slice(0, 7);
}

/** The account an account-level row belongs to, or LEGACY. Pure. */
function accountOfRow(row) {
  if (row.accountId) return String(row.accountId);
  const m = /^account:(.+)$/.exec(String(row.entityId || ''));
  return m ? m[1] : LEGACY;
}

/**
 * Fold account-level insight rows into one row per month, newest first, with a
 * total per account and overall. Months with no rows still appear (as zero) so
 * a gap is visible rather than skipped. Pure — exported for tests.
 *
 * @param {object[]} rows account-level MetaInsight rows ({ entityId, accountId, dateStart, spend })
 * @param {string[]} months 'YYYY-MM', newest first
 */
function foldMonthly(rows, months) {
  const out = new Map(months.map((m) => [m, { month: m, byAccount: {}, total: 0, days: new Set() }]));
  for (const r of rows) {
    const month = String(r.dateStart || '').slice(0, 7);
    const e = out.get(month);
    if (!e) continue;
    const acc = accountOfRow(r);
    const v = Number(r.spend) || 0;
    e.byAccount[acc] = (e.byAccount[acc] || 0) + v;
    e.total += v;
    e.days.add(r.dateStart);
  }
  return months.map((m) => {
    const e = out.get(m);
    const byAccount = {};
    for (const [k, v] of Object.entries(e.byAccount)) byAccount[k] = money(v);
    return { month: m, byAccount, total: money(e.total), daysWithSpend: e.days.size };
  });
}

/**
 * Ad spend per month for the last `months` months (this month included, to
 * date), per ad account.
 * @param {number} months 1..24
 * @param {Date} [now]
 */
async function monthlySpend(months, now = new Date()) {
  const n = Math.min(Math.max(Math.trunc(Number(months) || 6), 1), 24);
  const thisMonth = istDayKey(now).slice(0, 7);
  const list = Array.from({ length: n }, (_, i) => shiftMonth(thisMonth, i));
  const from = `${list[list.length - 1]}-01`;

  const [rows, accounts] = await Promise.all([
    MetaInsight.find(
      { level: 'account', dateStart: { $gte: from } },
      { entityId: 1, accountId: 1, dateStart: 1, spend: 1 }
    ).lean(),
    adAccounts(),
  ]);
  const monthsOut = foldMonthly(rows, list);
  const hasLegacy = monthsOut.some((m) => m.byAccount[LEGACY]);
  // The earliest day the mirror holds, so the UI can say a month is incomplete.
  const earliest = await MetaInsight.findOne({ level: 'account' }, { dateStart: 1 }).sort({ dateStart: 1 }).lean();

  return {
    thisMonth,
    lastMonth: monthsOut[1] || null,
    months: monthsOut,
    accounts: hasLegacy ? [...accounts, { id: LEGACY, name: 'Unassigned (older sync)' }] : accounts,
    dataFrom: earliest ? earliest.dateStart : null,
    units: { spend: 'rupees' },
  };
}

function resetCache() {
  accountCache = null;
  accountCacheAt = 0;
}

module.exports = {
  runningCampaigns,
  monthlySpend,
  adAccounts,
  budgetOf,
  foldMonthly,
  shiftMonth,
  accountOfRow,
  resetCache,
  LEGACY,
};
