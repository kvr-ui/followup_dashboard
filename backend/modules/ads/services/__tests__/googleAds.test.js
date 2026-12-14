// Google Ads spend: the pure shaping, the error wording, and overview() end to
// end with Google's token and search endpoints faked at fetch / OAuth level.
const test = require('node:test');
const assert = require('node:assert/strict');
const { OAuth2Client } = require('google-auth-library');

const g = require('../googleAds');
const { setEnvLine } = require('../../../../scripts/googleAdsConnect');

const ENV_KEYS = [
  'GOOGLE_ADS_CUSTOMER_ID',
  'GOOGLE_ADS_REFRESH_TOKEN',
  'GOOGLE_ADS_CLIENT_ID',
  'GOOGLE_ADS_CLIENT_SECRET',
  'GOOGLE_ADS_LOGIN_CUSTOMER_ID',
  'GOOGLE_ADS_DEVELOPER_TOKEN',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const realFetch = global.fetch;
const realGetAccessToken = OAuth2Client.prototype.getAccessToken;

function setEnv(vals) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vals);
  g.resetCache();
}
const FULL = {
  GOOGLE_ADS_CUSTOMER_ID: '670-172-5237',
  GOOGLE_ADS_REFRESH_TOKEN: 'rt',
  GOOGLE_CLIENT_ID: 'cid',
  GOOGLE_CLIENT_SECRET: 'sec',
};

test.afterEach(() => {
  global.fetch = realFetch;
  OAuth2Client.prototype.getAccessToken = realGetAccessToken;
});
test.after(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] == null) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test('units: micros → paise and rupees', () => {
  assert.equal(g.microsToPaise('500000000'), 50000); // ₹500 = 50,000 paise
  assert.equal(g.microsToRupees('1234567890'), 1234.57);
  assert.equal(g.microsToPaise(undefined), 0);
  assert.equal(g.microsToRupees(null), 0);
});

const camp = (id, budget, status = 'ELIGIBLE', extra = {}) => ({
  campaign: { id, name: `C${id}`, advertisingChannelType: 'SEARCH', primaryStatus: status, ...extra },
  campaignBudget: { resourceName: `customers/1/campaignBudgets/${id}`, amountMicros: budget, period: 'DAILY' },
});
const cost = (id, date, micros) => ({ campaign: { id }, segments: { date }, metrics: { costMicros: micros } });
const WIN = { weekFrom: '2026-12-05', monthFrom: '2026-12-01' };

test('shapeRunning: week / month windows, sort, totals', () => {
  const out = g.shapeRunning(
    [camp('1', '100000000'), camp('2', '300000000')],
    [
      cost('1', '2026-12-02', '10000000'), // month only
      cost('1', '2026-12-06', '5000000'), // both
      cost('2', '2026-11-30', '99000000'), // week window reaches back? no — weekFrom is 12-05
    ],
    WIN
  );
  assert.deepEqual(out.campaigns.map((c) => c.campaignId), ['2', '1']);
  const c1 = out.campaigns.find((c) => c.campaignId === '1');
  assert.equal(c1.spendThisMonth, 15);
  assert.equal(c1.spendLast7Days, 5);
  assert.equal(c1.dailyBudget, 10000);
  assert.equal(c1.channel, 'Search');
  assert.equal(out.totals.dailyBudget, 40000);
  assert.equal(out.totals.count, 2);
  assert.equal(out.totals.delivering, 2);
});

test('shapeRunning: week window crossing into last month counts for the week only', () => {
  const out = g.shapeRunning([camp('1', '0')], [cost('1', '2026-11-29', '7000000')], {
    weekFrom: '2026-11-28',
    monthFrom: '2026-12-01',
  });
  assert.equal(out.campaigns[0].spendLast7Days, 7);
  assert.equal(out.campaigns[0].spendThisMonth, 0);
});

test('shapeRunning: not-serving campaigns are flagged and left out of the daily total', () => {
  const out = g.shapeRunning(
    [camp('1', '100000000', 'NOT_ELIGIBLE', { primaryStatusReasons: ['ACCOUNT_SUSPENDED'] }), camp('2', '50000000', 'LIMITED')],
    [],
    WIN
  );
  const c1 = out.campaigns.find((c) => c.campaignId === '1');
  assert.equal(c1.delivering, false);
  assert.deepEqual(c1.statusReasons, ['ACCOUNT_SUSPENDED']);
  assert.equal(out.totals.dailyBudget, 5000);
  assert.equal(out.totals.delivering, 1);
});

test('shapeRunning: a shared budget is counted once', () => {
  const a = camp('1', '100000000');
  const b = camp('2', '100000000');
  b.campaignBudget.resourceName = a.campaignBudget.resourceName;
  a.campaignBudget.explicitlyShared = b.campaignBudget.explicitlyShared = true;
  const out = g.shapeRunning([a, b], [], WIN);
  assert.equal(out.totals.dailyBudget, 10000);
  assert.ok(out.campaigns.every((c) => c.sharedBudget));
});

test('shapeRunning: non-daily or missing budget, missing name', () => {
  const out = g.shapeRunning(
    [
      { campaign: { id: '9', primaryStatus: 'ELIGIBLE' }, campaignBudget: { period: 'CUSTOM_PERIOD', totalAmountMicros: '2000000000' } },
      { campaign: { id: '8', primaryStatus: 'ELIGIBLE' } },
    ],
    [],
    WIN
  );
  const c9 = out.campaigns.find((c) => c.campaignId === '9');
  assert.equal(c9.dailyBudget, null);
  assert.equal(c9.lifetimeBudget, 200000);
  assert.equal(c9.name, 'Campaign 9');
  assert.equal(out.campaigns.find((c) => c.campaignId === '8').dailyBudget, null);
  assert.equal(out.totals.dailyBudget, 0);
});

test('foldMonths: sums per month, zero for empty months, ignores others', () => {
  const out = g.foldMonths(
    [
      { segments: { month: '2026-12-01' }, metrics: { costMicros: '1500000' } },
      { segments: { month: '2026-12-01' }, metrics: { costMicros: '500000' } },
      { segments: { month: '2026-10-01' }, metrics: { costMicros: '9000000' } },
      { segments: {}, metrics: {} },
    ],
    ['2026-12', '2026-11']
  );
  assert.deepEqual(out, { '2026-12': 2, '2026-11': 0 });
});

test('describeApiError: known codes get plain words, others pass through', () => {
  const body = (code, message = 'm') => ({
    error: { message: 'outer', details: [{ errors: [{ errorCode: { authorizationError: code }, message }] }] },
  });
  assert.match(g.describeApiError(403, body('DEVELOPER_TOKEN_NOT_APPROVED')), /Test level/);
  assert.match(g.describeApiError(403, body('USER_PERMISSION_DENIED')), /cannot see this Google Ads account/);
  assert.equal(g.describeApiError(400, body('OTHER', 'Bad thing')), 'Bad thing (OTHER)');
  assert.match(
    g.describeApiError(403, { error: { status: 'PERMISSION_DENIED', message: 'Google Ads API has not been used in project 1' } }),
    /not enabled/
  );
  assert.equal(g.describeApiError(502, null), 'Google Ads API answered 502');
  assert.equal(g.describeApiError(500, { error: { message: 'boom' } }), 'boom');
});

test('setEnvLine: replaces in place, appends otherwise, $ in value is literal', () => {
  assert.equal(setEnvLine('A=1\nB=2\n', 'B', 'x'), 'A=1\nB=x\n');
  assert.equal(setEnvLine('A=1', 'B', 'x'), 'A=1\nB=x\n');
  assert.equal(setEnvLine('A=1\n\n\n', 'B', 'x'), 'A=1\nB=x\n');
  assert.equal(setEnvLine('B=old\n', 'B', 'a$&b$1'), 'B=a$&b$1\n');
  assert.equal(setEnvLine('XB=1\n', 'B', 'x'), 'XB=1\nB=x\n');
});

// ---------------------------------------------------------------------------
// overview()
// ---------------------------------------------------------------------------

test('overview: not configured lists what is missing and calls nothing', async () => {
  setEnv({ GOOGLE_CLIENT_ID: 'cid' });
  global.fetch = () => assert.fail('no network expected');
  const out = await g.overview(6);
  assert.equal(out.configured, false);
  assert.deepEqual(out.missing, ['GOOGLE_ADS_CUSTOMER_ID', 'GOOGLE_ADS_REFRESH_TOKEN', 'GOOGLE_ADS_CLIENT_SECRET']);
});

function fakeGoogle(answer) {
  const calls = [];
  OAuth2Client.prototype.getAccessToken = async () => ({ token: 'at' });
  global.fetch = async (url, opts) => {
    const { query, pageToken } = JSON.parse(opts.body);
    calls.push({ url, headers: opts.headers, query, pageToken });
    const r = answer(query, pageToken);
    return { ok: r.status == null || r.status < 400, status: r.status || 200, text: async () => JSON.stringify(r.body) };
  };
  return calls;
}

const NOW = new Date('2026-12-11T06:00:00Z');

test('overview: full happy path, headers, pagination, cache', async () => {
  setEnv({ ...FULL, GOOGLE_ADS_LOGIN_CUSTOMER_ID: '466-156-8096' });
  const calls = fakeGoogle((q, page) => {
    if (/FROM customer LIMIT 1/.test(q)) {
      return { body: { results: [{ customer: { descriptiveName: 'FOCAS Edu', currencyCode: 'INR', timeZone: 'Asia/Calcutta' } }] } };
    }
    if (/campaign.status = 'ENABLED'/.test(q)) return { body: { results: [camp('1', '200000000')] } };
    if (/segments.date, metrics.cost_micros FROM campaign/.test(q)) {
      return page
        ? { body: { results: [cost('1', '2026-12-10', '3000000')] } }
        : { body: { results: [cost('1', '2026-12-01', '1000000')], nextPageToken: 'p2' } };
    }
    if (/segments.month/.test(q)) {
      assert.match(q, /BETWEEN '2026-07-01' AND '2026-12-11'/);
      return { body: { results: [{ segments: { month: '2026-11-01' }, metrics: { costMicros: '42000000' } }] } };
    }
    throw new Error(`unexpected query ${q}`);
  });

  const out = await g.overview(6, NOW);
  assert.equal(out.configured, true);
  assert.equal(out.error, undefined);
  assert.equal(out.account.name, 'FOCAS Edu');
  assert.equal(out.account.id, '6701725237');
  assert.equal(out.running.totals.dailyBudget, 20000);
  assert.equal(out.running.campaigns[0].spendThisMonth, 4);
  assert.equal(out.running.campaigns[0].spendLast7Days, 3);
  assert.equal(out.monthly['2026-11'], 42);
  assert.equal(out.monthly['2026-12'], 0);
  assert.equal(Object.keys(out.monthly).length, 6);
  assert.equal(calls.length, 5); // 4 queries + 1 extra page
  assert.ok(calls[0].url.endsWith('/v26/customers/6701725237/googleAds:search'));
  assert.equal(calls[0].headers['login-customer-id'], '4661568096');
  assert.equal(calls[0].headers.Authorization, 'Bearer at');
  assert.equal(calls[0].headers['developer-token'], undefined);

  await g.overview(6, NOW);
  assert.equal(calls.length, 5, 'second call is served from cache');
});

test('overview: API error comes back as { error }, is not cached, does not throw', async () => {
  setEnv(FULL);
  let n = 0;
  fakeGoogle(() => {
    n++;
    return {
      status: 403,
      body: { error: { message: 'x', details: [{ errors: [{ errorCode: { authorizationError: 'DEVELOPER_TOKEN_NOT_APPROVED' } }] }] } },
    };
  });
  const out = await g.overview(6, NOW);
  assert.equal(out.configured, true);
  assert.match(out.error, /Test level/);
  const before = n;
  await g.overview(6, NOW);
  assert.ok(n > before, 'a failure is retried, not cached');
});

test('overview: expired refresh token is explained', async () => {
  setEnv(FULL);
  OAuth2Client.prototype.getAccessToken = async () => {
    const e = new Error('invalid_grant');
    e.response = { data: { error: 'invalid_grant' } };
    throw e;
  };
  global.fetch = () => assert.fail('no search without a token');
  const out = await g.overview(6, NOW);
  assert.match(out.error, /googleAdsConnect/);
});

test('overview: network failure and non-JSON answers do not throw', async () => {
  setEnv(FULL);
  OAuth2Client.prototype.getAccessToken = async () => ({ token: 'at' });
  global.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const out = await g.overview(6, NOW);
    assert.equal(out.configured, true);
    assert.match(out.error, /could not be reached/);
    assert.doesNotMatch(out.error, /fetch failed/);
  } finally {
    console.error = quiet;
  }

  global.fetch = async () => ({ ok: false, status: 502, text: async () => '<html>Bad gateway</html>' });
  const out2 = await g.overview(6, NOW);
  assert.equal(out2.error, 'Google Ads API answered 502');
});

test('overview: GOOGLE_ADS_CLIENT_ID overrides the sign-in client', async () => {
  setEnv({ ...FULL, GOOGLE_ADS_CLIENT_ID: 'ads-cid', GOOGLE_ADS_CLIENT_SECRET: 'ads-sec', GOOGLE_ADS_DEVELOPER_TOKEN: 'dt' });
  let seen = null;
  OAuth2Client.prototype.getAccessToken = async function () {
    seen = this._clientId;
    return { token: 'at' };
  };
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push(opts.headers);
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const out = await g.overview(1, NOW);
  assert.equal(seen, 'ads-cid');
  assert.equal(calls[0]['developer-token'], 'dt');
  assert.deepEqual(out.running.campaigns, []);
  assert.deepEqual(out.monthly, { '2026-12': 0 });
});
