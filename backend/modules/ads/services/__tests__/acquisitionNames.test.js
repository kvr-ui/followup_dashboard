// acquisitionView for a Meta lead: ad set / ad / form name, and the campaign
// name falling back to the one Meta sent with the lead.
const test = require('node:test');
const assert = require('node:assert/strict');

const MetaLead = require('../../models/MetaLead');
const WebLead = require('../../models/WebLead');
const MetaCampaign = require('../../models/MetaCampaign');

const LEADS = {
  full: {
    _id: 'full',
    createdTime: '2026-12-10T07:47:46+0000',
    adId: 'a1',
    adName: 'Ad 1',
    adsetId: 's1',
    adsetName: 'Main Cities',
    formId: 'f1',
    formName: 'Foundation Form x META 1211',
    campaignId: 'known',
    campaignName: 'Name Meta sent',
    fieldData: [],
  },
  // Campaign the ads sync never mirrored: no id stored, only Meta's name.
  unknownCampaign: { _id: 'unknownCampaign', createdTime: '2026-12-10T07:47:46+0000', campaignId: null, campaignName: 'KIT campaign', formId: 'f2', fieldData: [] },
  // Synced before names were stored.
  bare: { _id: 'bare', createdTime: '2026-12-10T07:47:46+0000', adId: 'a9', formId: 'f9', campaignId: null, fieldData: [] },
};
MetaLead.findOne = (filter) => ({ lean: () => Promise.resolve(LEADS[filter._id] || null) });
WebLead.findOne = () => ({
  lean: () => Promise.resolve({ _id: '0123456789abcdef01234567', createdAt: new Date('2026-12-11'), source: 'foundation-school', utmCampaign: 'u' }),
});
MetaCampaign.find = () => ({ lean: () => Promise.resolve([{ _id: 'known', name: 'Name from the ads sync' }]) });

const { buildAcquisition } = require('../acquisitionView');

const metaTask = (id) => ({ leadSource: 'meta', linkedLeadId: id });

test('a fully named Meta lead: form name, ad set, ad, and the synced campaign name wins', async () => {
  const a = await buildAcquisition(metaTask('full'));
  assert.equal(a.formLabel, 'Foundation Form x META 1211');
  assert.equal(a.formId, 'f1');
  assert.deepEqual(a.adset, { id: 's1', name: 'Main Cities' });
  assert.deepEqual(a.ad, { id: 'a1', name: 'Ad 1' });
  assert.equal(a.campaign.name, 'Name from the ads sync');
  assert.equal(a.campaign.resolvedBy, 'id');
});

test('a campaign the sync does not know still shows Meta\'s name, with no id', async () => {
  const a = await buildAcquisition(metaTask('unknownCampaign'));
  assert.deepEqual(a.campaign, { id: null, name: 'KIT campaign', resolvedBy: 'id' });
  assert.equal(a.adset, null);
  assert.equal(a.ad, null);
});

test('an old lead with no names: form id as the label, ad by id, no campaign', async () => {
  const a = await buildAcquisition(metaTask('bare'));
  assert.equal(a.formLabel, 'f9');
  assert.deepEqual(a.ad, { id: 'a9', name: null });
  assert.equal(a.adset, null);
  assert.equal(a.campaign, null);
});

test('a web lead never gets ad set / ad blocks', async () => {
  const a = await buildAcquisition({ leadSource: 'web', linkedLeadId: '0123456789abcdef01234567' });
  assert.equal(a.source, 'web');
  assert.equal(a.adset, null);
  assert.equal(a.ad, null);
  assert.equal(a.formLabel, 'foundation-school');
});

test('no linked lead: null, not an object of nulls', async () => {
  assert.equal(await buildAcquisition(metaTask('missing')), null);
  assert.equal(await buildAcquisition({ leadSource: 'meta', linkedLeadId: null }), null);
});
