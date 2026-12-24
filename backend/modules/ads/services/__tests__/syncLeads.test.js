// syncLeads: form discovery, names, re-linking new leads, never blanking names.
// Meta, Mongo and the linker are stubbed BEFORE syncLeads is required (it
// destructures linkLead at require time).
const test = require('node:test');
const assert = require('node:assert/strict');

const meta = require('../metaClient');
const leadLinker = require('../leadLinker');
const MetaLead = require('../../models/MetaLead');
const MetaCampaign = require('../../models/MetaCampaign');
const contactCampaigns = require('../contactCampaigns');

let linkCalls = [];
let linkBehaviour = () => ({ taskId: 't1', matchedBy: 'phoneKey' });
leadLinker.linkLead = async (lead) => {
  linkCalls.push(lead._id);
  return linkBehaviour(lead);
};
contactCampaigns.fillContactCampaigns = async () => 0;

let writes = [];
let upserted = {};
MetaLead.bulkWrite = async (ops) => {
  writes.push(...ops);
  return { upsertedIds: upserted };
};
let nameBackfills = [];
MetaLead.updateMany = async (filter, update) => {
  nameBackfills.push({ filter, update });
  return { modifiedCount: 0 };
};
let findResult = [];
MetaLead.find = (filter) => ({ lean: () => Promise.resolve(findResult.filter((l) => filter._id.$in.includes(l._id))) });
MetaCampaign.find = () => ({ lean: () => Promise.resolve([{ _id: 'c1' }]) });

const { syncLeads, syncAllLeads, resolveForms, linkNewLeads, upsertedIdsOf } = require('../syncLeads');

function reset() {
  writes = [];
  nameBackfills = [];
  upserted = {};
  linkCalls = [];
  findResult = [];
  linkBehaviour = () => ({ taskId: 't1', matchedBy: 'phoneKey' });
  delete process.env.META_PAGE_ID;
  delete process.env.META_LEAD_FORM_IDS;
}

const quiet = async (fn) => {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    console.warn = warn;
  }
};

test('upsertedIdsOf reads every driver result shape', () => {
  assert.deepEqual(upsertedIdsOf({ upsertedIds: { 0: 'a', 3: 'b' } }), ['a', 'b']);
  assert.deepEqual(upsertedIdsOf({ result: { upserted: [{ index: 0, _id: 'x' }] } }), ['x']);
  assert.deepEqual(upsertedIdsOf({}), []);
  assert.deepEqual(upsertedIdsOf(null), []);
  assert.deepEqual(upsertedIdsOf({ upsertedIds: { 0: null } }), []);
});

test('resolveForms: discovered forms plus explicit ids, no duplicates', async () => {
  reset();
  process.env.META_PAGE_ID = 'page1';
  process.env.META_LEAD_FORM_IDS = 'f2, f3 ,,';
  meta.getLeadForms = async () => [{ id: 'f1', name: 'Form one' }, { id: 'f2', name: 'Form two' }];
  const forms = await resolveForms();
  assert.deepEqual(forms, [
    { id: 'f1', name: 'Form one' },
    { id: 'f2', name: 'Form two' },
    { id: 'f3', name: null },
  ]);
});

test('resolveForms: discovery failing still syncs the explicit list', async () => {
  reset();
  process.env.META_PAGE_ID = 'page1';
  process.env.META_LEAD_FORM_IDS = 'f9';
  meta.getLeadForms = async () => {
    throw new Error('(#190) This method must be called with a Page Access Token');
  };
  const forms = await quiet(() => resolveForms());
  assert.deepEqual(forms, [{ id: 'f9', name: null }]);
});

test('nothing configured: the lead sync fails instead of reporting 0 leads', async () => {
  reset();
  assert.deepEqual(await resolveForms(), []);
  await assert.rejects(quiet(() => syncAllLeads()), /META_PAGE_ID or META_LEAD_FORM_IDS/);
});

test('syncLeads stores the names, keeps unknown campaigns out, never blanks a name', async () => {
  reset();
  meta.getLeads = async () => [
    {
      id: 'L1',
      createdTime: '2026-12-10T07:47:46+0000',
      adId: 'a1',
      adName: 'Ad 1',
      adsetId: 's1',
      adsetName: 'Main Cities',
      campaignId: 'c1',
      campaignName: 'Foundation 1311',
      formId: 'f1',
      fieldData: [{ name: 'phone_number', values: ['+919994420211'] }],
    },
    // Meta sent no names and a campaign the ads sync does not know.
    { id: 'L2', createdTime: '2026-12-10T08:00:00+0000', adId: 'a2', campaignId: 'cX', formId: 'f1', fieldData: [] },
  ];
  await syncLeads('f1', 'Foundation Form');
  const [l1, l2] = writes.map((w) => w.updateOne.update.$set);
  assert.equal(l1.adName, 'Ad 1');
  assert.equal(l1.adsetName, 'Main Cities');
  assert.equal(l1.campaignName, 'Foundation 1311');
  assert.equal(l1.formName, 'Foundation Form');
  assert.equal(l1.campaignId, 'c1');
  assert.equal(l1.phoneKey, '9994420211');
  assert.equal(l2.campaignId, null, 'an unknown campaign id is not stored as campaignId');
  for (const k of ['adName', 'adsetId', 'adsetName', 'campaignName', 'phoneKey']) {
    assert.ok(!(k in l2), `${k} must not be written as null`);
  }
  assert.equal(l2.formName, 'Foundation Form');
});

test('syncLeads looks the form name up when discovery did not give one; a failed lookup is not fatal', async () => {
  reset();
  meta.getLeads = async () => [{ id: 'L1', createdTime: '2026-12-10T07:47:46+0000', formId: 'f1', fieldData: [] }];
  meta.getLeadForm = async () => ({ id: 'f1', name: 'Looked up' });
  await syncLeads('f1', null);
  assert.equal(writes[0].updateOne.update.$set.formName, 'Looked up');

  reset();
  meta.getLeads = async () => [{ id: 'L1', createdTime: '2026-12-10T07:47:46+0000', formId: 'f1', fieldData: [] }];
  meta.getLeadForm = async () => {
    throw new Error('boom');
  };
  await quiet(() => syncLeads('f1', null));
  assert.ok(!('formName' in writes[0].updateOne.update.$set));
});

test('older stored leads of the form (past Meta\'s 90 days) get the form name too', async () => {
  reset();
  meta.getLeads = async () => [{ id: 'L1', createdTime: '2026-12-10T07:47:46+0000', formId: 'f1', fieldData: [] }];
  await syncLeads('f1', 'Form One');
  assert.deepEqual(nameBackfills, [
    { filter: { formId: 'f1', formName: null }, update: { $set: { formName: 'Form One' } } },
  ]);

  reset();
  meta.getLeads = async () => [{ id: 'L1', createdTime: '2026-12-10T07:47:46+0000', formId: 'f1', fieldData: [] }];
  meta.getLeadForm = async () => ({ name: '' });
  await syncLeads('f1', null);
  assert.equal(nameBackfills.length, 0, 'no name, no backfill');
});

test('a form with no leads writes nothing and asks for no name', async () => {
  reset();
  let asked = false;
  meta.getLeads = async () => [];
  meta.getLeadForm = async () => {
    asked = true;
    return {};
  };
  assert.equal(await syncLeads('f1', null), 0);
  assert.equal(writes.length, 0);
  assert.equal(asked, false);
});

test('only NEWLY inserted leads are re-linked', async () => {
  reset();
  process.env.META_LEAD_FORM_IDS = 'f1';
  meta.getLeads = async () => [
    { id: 'OLD', createdTime: '2026-11-01T00:00:00+0000', formId: 'f1', fieldData: [] },
    { id: 'NEW', createdTime: '2026-12-11T00:00:00+0000', formId: 'f1', fieldData: [] },
  ];
  meta.getLeadForm = async () => ({ name: 'F' });
  upserted = { 1: 'NEW' };
  findResult = [{ _id: 'NEW', phoneKey: '9000000001', fieldData: [] }];
  await quiet(() => syncAllLeads());
  assert.deepEqual(linkCalls, ['NEW']);
});

test('linkNewLeads: one failing lead does not stop the rest; counts only real links', async () => {
  reset();
  findResult = [
    { _id: 'A', phoneKey: '1' },
    { _id: 'B', phoneKey: '2' },
    { _id: 'C', phoneKey: '3' },
  ];
  linkBehaviour = (lead) => {
    if (lead._id === 'A') throw new Error('mongo blip');
    if (lead._id === 'B') return { taskId: null, matchedBy: null }; // no task / shared phone
    return { taskId: 'tC', matchedBy: 'phoneKey' };
  };
  const linked = await quiet(() => linkNewLeads(['A', 'B', 'C']));
  assert.deepEqual(linkCalls, ['A', 'B', 'C']);
  assert.equal(linked, 1);
  assert.equal(await linkNewLeads([]), 0);
});

test('one form failing does not stop the other forms', async () => {
  reset();
  process.env.META_LEAD_FORM_IDS = 'bad,good';
  meta.getLeads = async (formId) => {
    if (formId === 'bad') throw new Error('form deleted');
    return [{ id: 'G1', createdTime: '2026-12-11T00:00:00+0000', formId: 'good', fieldData: [] }];
  };
  meta.getLeadForm = async () => ({ name: 'Good' });
  assert.equal(await quiet(() => syncAllLeads()), 1);
});

test('every form failing fails the sync', async () => {
  reset();
  process.env.META_LEAD_FORM_IDS = 'a,b';
  meta.getLeads = async () => {
    throw new Error('token expired');
  };
  await assert.rejects(quiet(() => syncAllLeads()), /Every Meta lead form failed.*token expired/);
});

test('sinceMs reaches the Meta read', async () => {
  reset();
  process.env.META_LEAD_FORM_IDS = 'f1';
  let seen = null;
  meta.getLeads = async (formId, options) => {
    seen = options;
    return [];
  };
  assert.equal(await quiet(() => syncAllLeads({ sinceMs: 1000 })), 0);
  assert.deepEqual(seen, { sinceMs: 1000 });
});
