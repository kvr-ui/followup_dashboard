// Is Bigin set up the way the dashboard's deal form needs it? Run on the server
// (where the ZOHO_* credentials live) before relying on the form.
//
//   node modules/deals/scripts/checkDealSetup.js                 READ-ONLY
//   node modules/deals/scripts/checkDealSetup.js --no-db         skip the dashboard-users check
//   node modules/deals/scripts/checkDealSetup.js --write-test <biginContactId>
//        ALSO creates one deal named "ZZ dashboard setup check — delete me" on that
//        contact, reads it back, and deletes it. Pick a TEST contact.
//
// Every line is PASS / WARN / FAIL; the exit code is 1 if anything FAILed.
//
// What the read-only run proves:
//   - the credentials work and can read Bigin's field + layout metadata
//   - the Pitched / Pitched Date / Course Category fields resolve, with their types
//   - the "Sale" pipeline resolves, and its stages
//   - real Sale deals carry the pipeline keys the form sends (Layout / Pipeline /
//     Sub_Pipeline) with the values the form would send — the write format,
//     checked against Bigin's own records without writing
//   - the pitch fields' API names appear on real records (the sync's read path)
//   - every dashboard sales rep resolves to a Bigin owner id (Owner on create)
// What only --write-test proves: the token may CREATE (and delete) deals.

require('dotenv').config();

const zoho = require('../../../services/zoho');
const { getDealFields } = require('../services/dealFields');
const { buildDealRecord, pitchFields } = require('../services/dealWrite');
const { resolveOwnerId } = require('../services/ownerResolver');

const TEST_DEAL_NAME = 'ZZ dashboard setup check — delete me';

function makeReport(log) {
  const results = [];
  const line = (level, msg) => {
    results.push({ level, msg });
    log(`${level.padEnd(4)}  ${msg}`);
  };
  return {
    pass: (m) => line('PASS', m),
    warn: (m) => line('WARN', m),
    fail: (m) => line('FAIL', m),
    info: (m) => log(`      ${m}`),
    failed: () => results.some((r) => r.level === 'FAIL'),
    results,
  };
}

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

/** Does a raw Bigin record sit in the resolved pipeline? */
function inPipeline(rec, pipeline) {
  const id = pipeline.layout && pipeline.layout.id;
  if (id && rec.Layout && String(rec.Layout.id) === id) return true;
  if (id && rec.Pipeline && String(rec.Pipeline.id) === id) return true;
  if (pipeline.subPipeline && rec.Sub_Pipeline === pipeline.subPipeline) return true;
  return false;
}

async function checkUsers(report, { db }) {
  const res = await zoho.apiGet('/users?type=ActiveUsers&per_page=200');
  if (res.ok) {
    report.pass(`Bigin users readable: ${((res.json && res.json.users) || []).length} active`);
  } else {
    // Not fatal: owners are resolved from records instead (ownerResolver.js).
    report.warn(
      `Bigin /users refused (${res.error}). Owners will be resolved from deal/contact records instead. ` +
        'To make it direct, re-issue the refresh token with the ZohoBigin.users.READ scope added.'
    );
  }
  if (!db) {
    report.info('dashboard reps not checked (--no-db)');
    return;
  }

  const mongoose = require('mongoose');
  const connectDB = require('../../../config/db');
  const User = require('../../../models/User');
  await connectDB();
  try {
    const reps = await User.find({ role: { $ne: 'admin' } }, { name: 1, username: 1, ownerEmail: 1 }).lean();
    let ok = 0;
    for (const r of reps) {
      const who = `"${r.name || r.username}" (${r.ownerEmail || 'no owner email'})`;
      const id = r.ownerEmail ? await resolveOwnerId(r.ownerEmail) : null;
      if (id) ok += 1;
      else report.warn(`rep ${who}: no Bigin user id found — "+ Deal" will refuse them until they own a record in Bigin`);
    }
    if (reps.length) report[ok === reps.length ? 'pass' : 'info'](`${ok} of ${reps.length} dashboard reps resolve to a Bigin owner id`);
  } finally {
    await mongoose.disconnect();
  }
}

async function checkRecords(report, meta) {
  const res = await zoho.apiGet('/Deals?per_page=200&sort_by=Modified_Time&sort_order=desc');
  if (!res.ok) {
    report.fail(`deals could not be listed (${res.error})`);
    return;
  }
  const rows = (res.json && res.json.data) || [];
  const sale = rows.filter((r) => inPipeline(r, meta.pipeline));
  if (!sale.length) {
    report.warn(
      `none of the ${rows.length} most recent deals is recognisably in "${meta.pipeline.name}" — the pipeline keys sent on create could not be confirmed against real records`
    );
    const sample = rows[0];
    if (sample) {
      report.info(`a recent deal carries: Layout=${JSON.stringify(sample.Layout)} Pipeline=${JSON.stringify(sample.Pipeline)} Sub_Pipeline=${JSON.stringify(sample.Sub_Pipeline)}`);
    }
  } else {
    const r = sale[0];
    report.pass(`${sale.length} of the ${rows.length} most recent deals are in "${meta.pipeline.name}" — create will send the same keys`);
    report.info(`e.g. "${r.Deal_Name}": Layout=${JSON.stringify(r.Layout)} Pipeline=${JSON.stringify(r.Pipeline)}`);
    report.info(`create will send: Layout=${JSON.stringify({ id: meta.pipeline.layout && meta.pipeline.layout.id })} Pipeline=${JSON.stringify(meta.pipeline.pipelineValue)}`);
    const unknownStages = [...new Set(sale.map((d) => d.Stage))].filter((s) => s && !meta.stages.includes(s));
    if (unknownStages.length) report.warn(`real Sale deals use stages the form does not offer: ${unknownStages.join(', ')}`);
  }

  // The sync reads the pitch by API name: the key must exist on list records.
  if (rows.length) {
    const keys = [meta.pitched, meta.pitchedDate, meta.courseCategory].filter(Boolean).map((f) => f.apiName);
    const absent = keys.filter((k) => !rows.some((r) => k in r));
    if (absent.length) {
      report.warn(`list records omit ${absent.join(', ')} — the sync will read them per deal instead (one extra call each)`);
    } else {
      report.pass(`real records carry ${keys.join(', ')} — the sync reads the pitch directly`);
    }
  }
}

async function writeTest(report, meta, contactId) {
  const stage = meta.stages.find((s) => !/^closed/i.test(s)) || meta.stages[0];
  const pitch = pitchFields(
    { pitched: true, pitchedDate: todayIST(), courseCategory: meta.courseCategory.options[0] || null },
    meta
  );
  if (pitch.error) {
    report.fail(`could not build the test pitch: ${pitch.error}`);
    return;
  }
  const record = buildDealRecord(meta, { name: TEST_DEAL_NAME, stage, contactId, pitchFields: pitch.fields });
  report.info(`sending: ${JSON.stringify(record)}`);

  const created = await zoho.createRecord('Deals', record);
  if (!created.ok) {
    report.fail(`Bigin refused to create the test deal: ${created.error}`);
    return;
  }
  report.pass(`test deal created (id ${created.id})`);

  try {
    const back = await zoho.apiGet(`/Deals/${created.id}`);
    const rec = back.ok && back.json && back.json.data && back.json.data[0];
    if (!rec) {
      report.fail('the test deal could not be read back');
    } else {
      if (inPipeline(rec, meta.pipeline)) report.pass(`it landed in "${meta.pipeline.name}"`);
      else report.fail(`it did NOT land in "${meta.pipeline.name}": Layout=${JSON.stringify(rec.Layout)} Pipeline=${JSON.stringify(rec.Pipeline)} Sub_Pipeline=${JSON.stringify(rec.Sub_Pipeline)}`);
      const roundTrip = Object.entries(pitch.fields).filter(([k, v]) => {
        const got = rec[k];
        if (Array.isArray(v)) return !Array.isArray(got) || got.join() !== v.join();
        if (typeof v === 'string' && typeof got === 'string') return !got.startsWith(v.slice(0, 10));
        return got !== v;
      });
      if (roundTrip.length) {
        report.fail(`pitch fields did not round-trip: ${roundTrip.map(([k, v]) => `${k} sent ${JSON.stringify(v)} got ${JSON.stringify(rec[k])}`).join('; ')}`);
      } else {
        report.pass('Pitched, Pitched Date and Course Category round-tripped');
      }
    }
  } finally {
    const del = await zoho.deleteRecord('Deals', created.id);
    if (del.ok) report.pass('test deal deleted');
    else report.fail(`test deal ${created.id} was NOT deleted (${del.error}) — delete "${TEST_DEAL_NAME}" in Bigin by hand`);
  }
}

/**
 * Run every check. Returns the report; never throws for a Bigin failure.
 * @param {{db?: boolean, writeContactId?: string|null, log?: Function}} opts
 */
async function runChecks({ db = true, writeContactId = null, log = console.log } = {}) {
  const report = makeReport(log);

  if (!zoho.isConfigured()) {
    report.fail('Bigin is not configured: set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN (and ZOHO_PRODUCT=bigin, ZOHO_REGION=in)');
    return report;
  }
  if (String(process.env.ZOHO_PRODUCT || '').toLowerCase() !== 'bigin' && !process.env.__DEAL_CHECK_TEST__) {
    report.fail(`ZOHO_PRODUCT is "${process.env.ZOHO_PRODUCT || 'crm (default)'}" — it must be "bigin"`);
    return report;
  }

  let meta;
  try {
    meta = await getDealFields();
    report.pass('Bigin field metadata readable');
  } catch (err) {
    report.fail(`Bigin field metadata could not be read: ${err.message}`);
    return report;
  }

  for (const [key, label] of [['pitched', 'Pitched'], ['pitchedDate', 'Pitched Date'], ['courseCategory', 'Course Category']]) {
    const f = meta[key];
    if (f) report.pass(`"${label}" -> ${f.apiName}${f.type ? ` (${f.type})` : ''}`);
    else report.fail(`"${label}" not found on Deals — check the label in Bigin, or pin BIGIN_FIELD_* in .env`);
  }
  if (meta.pitched && meta.pitchedDate && meta.courseCategory) {
    if (meta.courseCategory.options.length) report.info(`Course Category options: ${meta.courseCategory.options.join(' | ')}`);
    else report.fail('Course Category has no options');
    if (!['date', 'datetime'].includes(meta.pitchedDate.type)) report.warn(`Pitched Date is a "${meta.pitchedDate.type}" field, not a date`);
    if (meta.courseCategory.type === 'multiselectpicklist') report.warn('Course Category is multi-select; the form sets one course');
  }

  const p = meta.pipeline;
  if (p.layout || p.subPipeline) {
    report.pass(`pipeline "${p.name}" -> ${p.layout ? `layout ${p.layout.name} (${p.layout.id})` : ''}${p.subPipeline ? ` sub-pipeline "${p.subPipeline}"` : ''}`);
  } else {
    report.fail(`pipeline "${p.name}" not found — set BIGIN_DEAL_PIPELINE to the exact pipeline name`);
  }
  if (meta.stages.length) report.info(`stages: ${meta.stages.join(' | ')}`);
  else report.fail('no stages found for the pipeline');

  await checkRecords(report, meta);
  await checkUsers(report, { db });

  if (writeContactId) {
    if (meta.missing.length) report.fail(`write test skipped — missing: ${meta.missing.join(', ')}`);
    else await writeTest(report, meta, writeContactId);
  } else {
    report.info('create permission not checked (read-only run). Add --write-test <test contact id> to check it.');
  }

  log(report.failed() ? '\nRESULT: FAIL — fix the FAIL lines before using the deal form.' : '\nRESULT: OK');
  return report;
}

module.exports = { runChecks, inPipeline, TEST_DEAL_NAME };

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--write-test');
  const writeContactId = i >= 0 ? args[i + 1] : null;
  if (i >= 0 && !/^\d+$/.test(writeContactId || '')) {
    console.error('--write-test needs a Bigin contact id (digits), e.g. --write-test 1190292000001354003');
    process.exit(2);
  }
  runChecks({ db: !args.includes('--no-db'), writeContactId })
    .then((r) => process.exit(r.failed() ? 1 : 0))
    .catch((err) => {
      console.error('check crashed:', err);
      process.exit(1);
    });
}
