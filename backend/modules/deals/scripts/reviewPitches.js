// Review pitched deals against the winning script, by hand — what the worker
// does on its own when PITCH_REVIEW_ENABLED=true (pitchReview/service.js).
//
//   node modules/deals/scripts/reviewPitches.js --deal <zohoId> --dry-run   preview one deal, write nothing
//   node modules/deals/scripts/reviewPitches.js --deal <zohoId> [--force]    review one deal and store it
//   node modules/deals/scripts/reviewPitches.js --pending [--limit 10]       one worker tick
//   node modules/deals/scripts/reviewPitches.js --list-due [--limit 50]      which deals the worker would review
//   node modules/deals/scripts/reviewPitches.js --list-pitched [--limit 20]  open pitched deals in this database
//   node modules/deals/scripts/reviewPitches.js --closed [--limit 50]        one-off: review won/lost pitched deals
//                                                                           that have no review yet (the worker
//                                                                           only reviews open deals). Add --list
//                                                                           to only show which ones, writing nothing.
//
// --uri-env NAME   connect to the URI held in env var NAME instead of MONGO_URI —
//                  e.g. preview a PRODUCTION deal from a dev machine:
//                    PROD_MONGO_URI='mongodb+srv://…' node modules/deals/scripts/reviewPitches.js \
//                      --uri-env PROD_MONGO_URI --deal <zohoId> --dry-run
//                  Only allowed together with --dry-run or a --list-* flag (read-only).
//
// --dry-run makes one model call and prints the review; it writes nothing to
// the database (not even the spend meter) and never writes to Bigin.
// (from backend/)

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '..', '.env') });

const mongoose = require('mongoose');
const service = require('../pitchReview/service');
const P = require('../pitchReview/playbook');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

function print(review) {
  const line = (k, v) => v && console.log(`  ${k.padEnd(14)} ${v}`);
  console.log(`\n  PITCH: ${String(review.pitchCompletion).toUpperCase()}  ·  script adherence ${review.scriptAdherence ?? '-'} / 100  ·  lead ${review.leadTemperature || '-'}`);
  line('summary', review.summary);
  line('temperature', review.temperatureReason);
  const lp = review.leadProfile || {};
  line('lead', Object.entries(lp).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' · '));
  console.log('\n  Stages');
  for (const s of review.stages || []) console.log(`    ${s.status.padEnd(15)} ${s.label}${s.evidence ? ` — ${s.evidence}` : ''}`);
  if ((review.riskFlags || []).length) {
    console.log('\n  Risk flags');
    for (const f of review.riskFlags) console.log(`    ! ${P.RISK_FLAGS[f] ? P.RISK_FLAGS[f].label : f}`);
  }
  if ((review.objections || []).length) {
    console.log('\n  Objections');
    for (const o of review.objections) console.log(`    [${o.status}] ${o.objection}${o.scriptReply ? `\n        → ${o.scriptReply}` : ''}`);
  }
  const n = review.nextCall;
  if (n) {
    console.log('\n  NEXT CALL');
    line('objective', n.objective);
    line('best time', n.bestTime);
    line('opener', n.opener);
    (n.talkingPoints || []).forEach((t, i) => line(`point ${i + 1}`, `${t.say}${t.why ? `   (${t.why})` : ''}`));
    (n.objectionPrep || []).forEach((o) => line('if they say', `"${o.ifLeadSays}" → ${o.reply}`));
    line('close ask', n.closeAsk);
    line('fallback', n.fallbackOffer);
    line('callback', n.callbackRule);
    (n.avoid || []).forEach((a) => line('avoid', a));
  }
  if ((review.complianceNotes || []).length) console.log(`\n  compliance guard: ${review.complianceNotes.join('; ')}`);
  if (review.evidence) console.log(`\n  evidence: ${JSON.stringify(review.evidence)}`);
}

async function run() {
  const uriEnv = opt('--uri-env', 'MONGO_URI');
  const readOnly =
    flag('--dry-run') || flag('--list-due') || flag('--list-pitched') || (flag('--closed') && flag('--list'));
  if (uriEnv !== 'MONGO_URI' && !readOnly) {
    throw new Error('--uri-env is only allowed with --dry-run, --list-due or --list-pitched');
  }
  const uri = process.env[uriEnv];
  if (!uri) throw new Error(`${uriEnv} is not set — check backend/.env or the command line`);
  // Read-only runs never build indexes or create collections, so pointing one
  // at another database (production) leaves it exactly as it was.
  await mongoose.connect(
    uri,
    readOnly ? { autoIndex: false, autoCreate: false, readPreference: 'secondaryPreferred' } : {}
  );
  const dbName = mongoose.connection.name;
  console.log(`db ${dbName} (${uriEnv}) · prompt ${P.PROMPT_VERSION}`);
  for (const pr of P.PRODUCTS.products) {
    console.log(`  product ${pr.key} · script ${pr.scriptUsed}${pr.draft ? ` (${pr.scriptFile} is DRAFT)` : ''} · version ${pr.version}`);
  }

  if (flag('--list-pitched')) {
    const Deal = require('../../calls/models/Deal');
    const rows = await Deal.find({ pitched: true, outcome: 'open' })
      .sort({ pitchedDate: -1 })
      .limit(Number(opt('--limit', 20)))
      .lean();
    console.log(`${rows.length} open pitched deal(s), newest pitch first:`);
    for (const d of rows) console.log(`  ${d.zohoId}  ${d.pitchedDate || '-'}  ${d.courseCategory || '-'}  ${d.ownerName || d.ownerEmail || '-'}  ${d.name || ''}`);
    return;
  }

  if (flag('--closed')) {
    const Deal = require('../../calls/models/Deal');
    const PitchReview = require('../models/PitchReview');
    const deals = await Deal.find({ pitched: true, outcome: { $in: ['won', 'lost'] } })
      .sort({ pitchedDate: -1 })
      .lean();
    const done = new Set(
      (
        await PitchReview.find(
          { dealZohoId: { $in: deals.map((d) => d.zohoId) }, status: { $in: ['ready', 'insufficient_evidence'] } },
          { dealZohoId: 1 }
        ).lean()
      ).map((r) => r.dealZohoId)
    );
    const todo = deals.filter((d) => !done.has(d.zohoId)).slice(0, Number(opt('--limit', 50)));
    console.log(`${todo.length} closed pitched deal(s) without a review:`);
    for (const d of todo) console.log(`  ${d.zohoId}  ${d.outcome.padEnd(4)}  ${d.courseCategory || '-'}  ${d.ownerName || d.ownerEmail || '-'}  ${d.name || ''}`);
    if (flag('--list') || !todo.length) return;
    const tally = {};
    for (const d of todo) {
      // One at a time: Sarvam rate-limits, and this is a one-off.
      const r = await service.reviewDeal(d.zohoId, {}).catch((err) => ({ outcome: 'failed', error: err.message }));
      tally[r.outcome] = (tally[r.outcome] || 0) + 1;
      console.log(`  ${d.zohoId}  ${r.outcome}${r.error ? ` — ${r.error}` : ''}`);
    }
    console.log('done:', tally);
    return;
  }

  if (flag('--list-due')) {
    const due = await service.dueDeals({ limit: Number(opt('--limit', 50)) });
    console.log(`${due.length} deal(s) due:`);
    for (const d of due) console.log(`  ${d.zohoId}  ${d.courseCategory || '-'}  ${d.ownerName || d.ownerEmail || '-'}  ${d.name || ''}`);
    return;
  }

  if (flag('--pending')) {
    if (!service.ENABLED()) console.log('Note: PITCH_REVIEW_ENABLED is off — the worker would not run.');
    const r = await service.reviewPending({ limit: Number(opt('--limit', 10)) });
    console.log(r);
    return;
  }

  const id = opt('--deal');
  if (!id) throw new Error('Pass --deal <zohoId>, --pending, --closed or --list-due');
  const r = await service.reviewDeal(id, { force: flag('--force'), dryRun: flag('--dry-run'), log: console.log });
  console.log(`outcome: ${r.outcome}${r.error ? ` — ${r.error}` : ''}`);
  if (r.error === 'Deal not found') {
    console.log(
      `  Deal ${id} is not in database "${dbName}". Run with --list-pitched to see the deals it has,\n` +
        '  or preview a production deal read-only with --uri-env (see the top of this file).'
    );
  }
  if (r.review) print(r.review);
  if (flag('--show-evidence') && r.evidenceText) console.log(`\n----- evidence sent -----\n${r.evidenceText}`);
  if (flag('--dry-run')) console.log('\nDry run: nothing was stored.');
}

run()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
