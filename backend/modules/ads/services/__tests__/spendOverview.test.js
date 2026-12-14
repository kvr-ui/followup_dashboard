const test = require('node:test');
const assert = require('node:assert/strict');

process.env.META_ACCESS_TOKEN = 'T';
process.env.META_AD_ACCOUNT_ID = '111,222';

const MetaCampaign = require('../../models/MetaCampaign');
const MetaAdset = require('../../models/MetaAdset');
const MetaInsight = require('../../models/MetaInsight');
const meta = require('../metaClient');

const q = (rows) => ({ lean: () => Promise.resolve(rows), sort: () => ({ lean: () => Promise.resolve(rows[0] || null) }) });
let campaigns = [];
let adsets = [];
let insights = [];
let insightFilter = null;
MetaCampaign.find = (f) => {
  assert.deepEqual(f, { effectiveStatus: 'ACTIVE' });
  return q(campaigns);
};
MetaAdset.find = () => q(adsets);
MetaInsight.find = (f) => {
  insightFilter = f;
  return q(insights);
};
MetaInsight.findOne = () => q(insights.length ? [{ dateStart: '2026-07-01' }] : []);
let infoCalls = 0;
let infoFails = false;
meta.getAdAccountInfo = async () => {
  infoCalls += 1;
  if (infoFails) throw new Error('meta down');
  return [
    { id: '111', name: 'Focas Official Ad Account', currency: 'INR' },
    { id: '222', name: 'Focas Edu - KIT', currency: 'INR' },
  ];
};

const s = require('../spendOverview');

const quiet = async (fn) => {
  const w = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = w;
  }
};

test('budgetOf: campaign budget wins; ABO sums active ad sets; none is null', () => {
  assert.deepEqual(s.budgetOf({ dailyBudget: 300000 }, [{ dailyBudget: 1 }]), {
    dailyBudget: 300000,
    lifetimeBudget: null,
    budgetLevel: 'campaign',
  });
  assert.deepEqual(s.budgetOf({ dailyBudget: null }, [{ dailyBudget: 80000 }, { dailyBudget: 20000 }]), {
    dailyBudget: 100000,
    lifetimeBudget: null,
    budgetLevel: 'adset',
  });
  assert.deepEqual(s.budgetOf({}, [{ lifetimeBudget: 500000 }]), {
    dailyBudget: null,
    lifetimeBudget: 500000,
    budgetLevel: 'adset',
  });
  assert.deepEqual(s.budgetOf({}, []), { dailyBudget: null, lifetimeBudget: null, budgetLevel: null });
  assert.deepEqual(s.budgetOf({}, undefined), { dailyBudget: null, lifetimeBudget: null, budgetLevel: null });
  // A lifetime-only campaign is still a campaign-level budget.
  assert.equal(s.budgetOf({ lifetimeBudget: 900000 }, []).budgetLevel, 'campaign');
});

test('shiftMonth crosses year boundaries', () => {
  assert.equal(s.shiftMonth('2026-12', 0), '2026-12');
  assert.equal(s.shiftMonth('2026-12', 1), '2026-11');
  assert.equal(s.shiftMonth('2026-01', 1), '2025-12');
  assert.equal(s.shiftMonth('2026-03', 14), '2025-01');
});

test('accountOfRow: explicit id, id inside entityId, else legacy', () => {
  assert.equal(s.accountOfRow({ accountId: '111', entityId: 'account:111' }), '111');
  assert.equal(s.accountOfRow({ entityId: 'account:222' }), '222');
  assert.equal(s.accountOfRow({ entityId: 'account' }), s.LEGACY);
});

test('foldMonthly: per account and total, gaps kept as zero, outside months ignored', () => {
  const rows = [
    { entityId: 'account:111', accountId: '111', dateStart: '2026-11-01', spend: 100.105 },
    { entityId: 'account:111', accountId: '111', dateStart: '2026-11-02', spend: 50 },
    { entityId: 'account:222', accountId: '222', dateStart: '2026-11-02', spend: 25 },
    { entityId: 'account', dateStart: '2026-10-05', spend: 10 },
    { entityId: 'account:111', accountId: '111', dateStart: '2026-05-01', spend: 999 },
  ];
  const out = s.foldMonthly(rows, ['2026-12', '2026-11', '2026-10']);
  assert.deepEqual(out[0], { month: '2026-12', byAccount: {}, total: 0, daysWithSpend: 0 });
  assert.deepEqual(out[1].byAccount, { 111: 150.11, 222: 25 });
  assert.equal(out[1].total, 175.11);
  assert.equal(out[1].daysWithSpend, 2);
  assert.deepEqual(out[2].byAccount, { [s.LEGACY]: 10 });
});

test('runningCampaigns: names accounts, ABO budget, 7-day and month-to-date spend, sorted by budget', async () => {
  s.resetCache();
  infoFails = false;
  campaigns = [
    { _id: 'c1', name: 'Small', accountId: '111', dailyBudget: 50000 },
    { _id: 'c2', name: 'ABO', accountId: '222', dailyBudget: null },
    { _id: 'c3', name: 'Big', accountId: '111', dailyBudget: 400000 },
  ];
  adsets = [{ campaignId: 'c2', dailyBudget: 120000 }, { campaignId: 'c1' }, { campaignId: 'c3' }];
  // "now" = 11 Dec 2026 IST: 7-day window 5–11 Dec, month window 1–11 Dec.
  insights = [
    { entityId: 'c1', dateStart: '2026-12-11', spend: 10 },
    { entityId: 'c1', dateStart: '2026-12-05', spend: 5 }, // in both windows
    { entityId: 'c1', dateStart: '2026-12-02', spend: 7 }, // month only
    { entityId: 'c3', dateStart: '2026-12-04', spend: 1 }, // month only (7d starts 5th)
  ];
  const r = await s.runningCampaigns(new Date('2026-12-11T10:00:00Z'));
  assert.equal(insightFilter.dateStart.$gte, '2026-12-01');
  assert.deepEqual(r.campaigns.map((c) => c.name), ['Big', 'ABO', 'Small']);
  const small = r.campaigns.find((c) => c.name === 'Small');
  assert.equal(small.spendLast7Days, 15);
  assert.equal(small.spendThisMonth, 22);
  assert.equal(small.accountName, 'Focas Official Ad Account');
  const abo = r.campaigns.find((c) => c.name === 'ABO');
  assert.equal(abo.dailyBudget, 120000);
  assert.equal(abo.budgetLevel, 'adset');
  assert.equal(abo.accountName, 'Focas Edu - KIT');
  assert.equal(r.totals.dailyBudget, 570000);
  assert.equal(r.totals.count, 3);
  assert.equal(r.totals.spendThisMonth, 23);
});

test('runningCampaigns early in a month: the 7-day window reaches back into last month', async () => {
  campaigns = [{ _id: 'c1', name: 'A', accountId: '111', dailyBudget: 1 }];
  adsets = [{ campaignId: 'c1' }];
  insights = [
    { entityId: 'c1', dateStart: '2026-11-28', spend: 3 }, // last month, inside 7 days
    { entityId: 'c1', dateStart: '2026-12-02', spend: 4 },
  ];
  const r = await s.runningCampaigns(new Date('2026-12-02T10:00:00Z'));
  assert.equal(insightFilter.dateStart.$gte, '2026-11-26');
  assert.equal(r.campaigns[0].spendLast7Days, 7);
  assert.equal(r.campaigns[0].spendThisMonth, 4);
});

test('nothing running: empty list and zero totals', async () => {
  campaigns = [];
  insights = [];
  const r = await s.runningCampaigns(new Date('2026-12-11T10:00:00Z'));
  assert.deepEqual(r.campaigns, []);
  assert.deepEqual(r.totals, { count: 0, delivering: 0, dailyBudget: 0, spendLast7Days: 0, spendThisMonth: 0 });
});

test('account names: Meta down falls back to ids, is not cached, and recovers', async () => {
  s.resetCache();
  infoFails = true;
  const down = await quiet(() => s.adAccounts());
  assert.deepEqual(down.map((a) => a.name), ['Ad account 111', 'Ad account 222']);
  infoFails = false;
  const up = await s.adAccounts();
  assert.equal(up[0].name, 'Focas Official Ad Account');
  const calls = infoCalls;
  await s.adAccounts();
  assert.equal(infoCalls, calls, 'a full answer is cached');
});

test('monthlySpend: last month is the second row; legacy rows add an "Unassigned" account', async () => {
  s.resetCache();
  insights = [
    { entityId: 'account:111', accountId: '111', dateStart: '2026-11-15', spend: 1000 },
    { entityId: 'account', dateStart: '2026-11-03', spend: 200 },
    { entityId: 'account:222', accountId: '222', dateStart: '2026-12-01', spend: 50 },
  ];
  const r = await s.monthlySpend(3, new Date('2026-12-11T10:00:00Z'));
  assert.deepEqual(r.months.map((m) => m.month), ['2026-12', '2026-11', '2026-10']);
  assert.equal(r.lastMonth.month, '2026-11');
  assert.equal(r.lastMonth.total, 1200);
  assert.ok(r.accounts.some((a) => a.id === s.LEGACY));
  assert.equal(r.dataFrom, '2026-07-01');

  insights = [{ entityId: 'account:111', accountId: '111', dateStart: '2026-11-15', spend: 1 }];
  const clean = await s.monthlySpend(1, new Date('2026-12-11T10:00:00Z'));
  assert.ok(!clean.accounts.some((a) => a.id === s.LEGACY));
  assert.equal(clean.lastMonth, null, 'one month asked for: no last month');
});

test('monthlySpend clamps silly month counts', async () => {
  insights = [];
  assert.equal((await s.monthlySpend(0, new Date('2026-12-11T10:00:00Z'))).months.length, 6);
  assert.equal((await s.monthlySpend(500, new Date('2026-12-11T10:00:00Z'))).months.length, 24);
});

test('an ACTIVE campaign with no active ad set is flagged and kept out of the budget total', async () => {
  s.resetCache();
  campaigns = [
    { _id: 'on', name: 'Delivering', accountId: '111', dailyBudget: 300000 },
    { _id: 'off', name: 'All ad sets paused', accountId: '111', dailyBudget: 500000 },
  ];
  adsets = [{ campaignId: 'on' }];
  insights = [];
  const r = await s.runningCampaigns(new Date('2026-12-11T10:00:00Z'));
  const off = r.campaigns.find((c) => c._id === 'off' || c.campaignId === 'off');
  assert.equal(off.delivering, false);
  assert.equal(off.activeAdsets, 0);
  assert.equal(off.dailyBudget, 500000, 'its own budget is still shown');
  assert.equal(r.totals.count, 2);
  assert.equal(r.totals.delivering, 1);
  assert.equal(r.totals.dailyBudget, 300000);
});

test('IST day boundary: 20:00 UTC on 30 Nov is already 1 Dec in India', async () => {
  campaigns = [{ _id: 'c1', name: 'A', accountId: '111', dailyBudget: 1 }];
  adsets = [{ campaignId: 'c1' }];
  insights = [
    { entityId: 'c1', dateStart: '2026-11-30', spend: 9 },
    { entityId: 'c1', dateStart: '2026-12-01', spend: 1 },
  ];
  const r = await s.runningCampaigns(new Date('2026-11-30T20:00:00Z'));
  assert.equal(r.asOf, '2026-12-01');
  assert.equal(r.windows.thisMonth.from, '2026-12-01');
  assert.equal(r.campaigns[0].spendThisMonth, 1);
  assert.equal(r.campaigns[0].spendLast7Days, 10);

  insights = [{ entityId: 'account:111', accountId: '111', dateStart: '2026-11-30', spend: 5 }];
  const m = await s.monthlySpend(2, new Date('2026-11-30T20:00:00Z'));
  assert.equal(m.thisMonth, '2026-12');
  assert.equal(m.lastMonth.month, '2026-11');
  assert.equal(m.lastMonth.total, 5);
});

test('a campaign with no account (synced before accounts were tagged) still lists', async () => {
  campaigns = [{ _id: 'c1', name: 'Old', dailyBudget: 1000 }];
  adsets = [{ campaignId: 'c1' }];
  insights = [];
  const r = await s.runningCampaigns(new Date('2026-12-11T10:00:00Z'));
  assert.equal(r.campaigns[0].accountId, null);
  assert.equal(r.campaigns[0].accountName, null);
});

test('an account id Meta does not name, and spend values that are null or strings', async () => {
  s.resetCache();
  campaigns = [{ _id: 'c1', name: 'X', accountId: '999', dailyBudget: 1 }];
  adsets = [{ campaignId: 'c1' }];
  insights = [
    { entityId: 'c1', dateStart: '2026-12-10', spend: null },
    { entityId: 'c1', dateStart: '2026-12-10', spend: '12.5' },
  ];
  const r = await s.runningCampaigns(new Date('2026-12-11T10:00:00Z'));
  assert.equal(r.campaigns[0].accountName, 'Ad account 999');
  assert.equal(r.campaigns[0].spendLast7Days, 12.5);
});
