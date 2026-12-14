const test = require('node:test');
const assert = require('node:assert/strict');

const Contact = require('../../../leads/models/Contact');
const MetaLead = require('../../models/MetaLead');

let leads = [];
let contacts = [];
let lastFind = null;
let ops = null;
MetaLead.find = (filter) => {
  assert.deepEqual(filter, { campaignId: { $ne: null } }, 'only leads with a known campaign');
  return { lean: () => Promise.resolve(leads) };
};
Contact.find = (filter) => {
  lastFind = filter;
  return { lean: () => Promise.resolve(contacts) };
};
Contact.bulkWrite = async (o) => {
  ops = o;
  return { modifiedCount: o.length };
};

const { fillContactCampaigns } = require('../contactCampaigns');

test('no Meta leads: nothing read, nothing written', async () => {
  leads = [];
  ops = null;
  assert.equal(await fillContactCampaigns(), 0);
  assert.equal(ops, null);
});

test('only contacts WITHOUT a campaign are asked for, and the write re-checks it', async () => {
  leads = [{ _id: 'L1', phoneKey: '9000000001', createdTime: '2026-12-10T10:00:00+0000', campaignId: 'c1', adsetId: 's1' }];
  contacts = [{ _id: 'k1', phoneKeys: ['9000000001'], createdTime: new Date('2026-12-10T10:03:00Z') }];
  assert.equal(await fillContactCampaigns(), 1);
  assert.equal(lastFind.metaCampaignId, null);
  assert.deepEqual(ops[0].updateOne.filter, { _id: 'k1', metaCampaignId: null });
  assert.deepEqual(ops[0].updateOne.update.$set, {
    metaCampaignId: 'c1',
    metaCampaignFrom: 'meta-lead',
    metaAdsetId: 's1',
  });
});

test('a lead without an ad set fills the campaign only', async () => {
  leads = [{ _id: 'L1', phoneKey: '9000000001', createdTime: '2026-12-10T10:00:00+0000', campaignId: 'c1' }];
  contacts = [{ _id: 'k1', phoneKeys: ['9000000001'], createdTime: new Date('2026-12-10T10:03:00Z') }];
  await fillContactCampaigns();
  assert.ok(!('metaAdsetId' in ops[0].updateOne.update.$set));
});

test('a contact whose lead is out of the time window is left alone', async () => {
  leads = [{ _id: 'L1', phoneKey: '9000000001', createdTime: '2026-10-01T10:00:00+0000', campaignId: 'c1' }];
  contacts = [{ _id: 'k1', phoneKeys: ['9000000001'], createdTime: new Date('2026-12-10T10:03:00Z') }];
  ops = null;
  assert.equal(await fillContactCampaigns(), 0);
  assert.equal(ops, null);
});
