// Several ad accounts: every account-scoped read goes to each account and is
// tagged; one failing account fails the read (so no stage prunes on a partial
// union); account-level insight rows are one per account.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.META_ACCESS_TOKEN = 'TOKEN';
process.env.META_AD_ACCOUNT_ID = 'act_111, 222';

const { MetaAdsConnector } = require('../../meta');
const { MetaClient } = require('../../meta/client/MetaClient');
const { LeadService } = require('../../meta/leads/LeadService');

const seen = [];
let failFor = null;
MetaAdsConnector.prototype.getCampaigns = async function getCampaigns() {
  seen.push(this.accountPath);
  if (failFor && this.accountPath === failFor) throw new Error('account disabled');
  return [{ id: `c-${this.accountPath}`, name: 'x' }];
};
MetaAdsConnector.prototype.getInsights = async function getInsights() {
  return [{ spend: this.accountPath === 'act_111' ? 10 : 20 }];
};
MetaAdsConnector.prototype.getLeads = async function getLeads() {
  return [{ via: this.accountPath }];
};

const meta = require('../metaClient');
const { entityIdFor } = require('../syncInsights');

test('campaigns come from every account, tagged with the account', async () => {
  seen.length = 0;
  const rows = await meta.getCampaigns();
  assert.deepEqual(seen, ['act_111', 'act_222']);
  assert.deepEqual(
    rows.map((r) => [r.id, r.accountId]),
    [
      ['c-act_111', '111'],
      ['c-act_222', '222'],
    ]
  );
});

test('one account failing fails the whole read (no partial union to prune against)', async () => {
  failFor = 'act_222';
  await assert.rejects(() => meta.getCampaigns(), /account disabled/);
  failFor = null;
});

test('insights are tagged per account and become one account-level row each', async () => {
  const rows = await meta.getInsights({ from: '2026-12-01', to: '2026-12-01', level: 'account' });
  assert.deepEqual(rows.map((r) => entityIdFor('account', r)), ['account:111', 'account:222']);
  assert.deepEqual(rows.map((r) => r.spend), [10, 20]);
});

test('entityIdFor: other levels unchanged; a row without an account keeps the legacy id', () => {
  assert.equal(entityIdFor('campaign', { campaignId: 'c1', accountId: '111' }), 'c1');
  assert.equal(entityIdFor('adset', { adsetId: 's1' }), 's1');
  assert.equal(entityIdFor('ad', { adId: 'a1' }), 'a1');
  assert.equal(entityIdFor('account', {}), 'account');
});

test('leads are not account-scoped: read once, through the first account', async () => {
  const rows = await meta.getLeads('f1');
  assert.deepEqual(rows, [{ via: 'act_111' }]);
});

test('MetaClient: a per-request access_token overrides the client token; default otherwise', () => {
  const c = new MetaClient({ accessToken: 'SYSTEM' });
  const own = new URL(c.buildUrl('/x', { fields: 'a' }));
  assert.equal(own.searchParams.get('access_token'), 'SYSTEM');
  const page = new URL(c.buildUrl('/x', { fields: 'a', access_token: 'PAGE' }));
  assert.equal(page.searchParams.get('access_token'), 'PAGE');
  assert.equal(page.searchParams.getAll('access_token').length, 1);
  const undef = new URL(c.buildUrl('/x', { access_token: undefined }));
  assert.equal(undef.searchParams.get('access_token'), 'SYSTEM');
});

test('LeadService.getForms lists forms with the Page token; falls back to the client token', async () => {
  const calls = [];
  const fake = {
    get: async (path) => (path === '/p1' ? { access_token: 'PAGE_TOKEN' } : { id: 'f', name: 'Form' }),
    getEdge: async (path, params) => {
      calls.push(params.access_token);
      return [{ id: 'f1', name: 'Form one', status: 'ACTIVE' }];
    },
  };
  const svc = new LeadService(fake);
  const forms = await svc.getForms('p1');
  assert.equal(calls[0], 'PAGE_TOKEN');
  assert.equal(forms[0].name, 'Form one');

  fake.get = async () => ({}); // token could not be minted
  await svc.getForms('p1');
  assert.equal(calls[1], undefined, 'no page token -> the client uses its own');

  assert.equal((await new LeadService({ get: async () => ({ id: 'f9', name: 'Nine' }) }).getForm('f9')).name, 'Nine');
  await assert.rejects(() => svc.getForm(''), /requires a formId/);
});
