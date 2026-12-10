// Copy Pitched / Pitched Date / Course Category from Bigin onto every mirrored
// deal whose copy differs — what the nightly job does (services/pitchSync), by hand.
//
//   node modules/deals/scripts/syncPitchFields.js --dry-run   (from backend/)
//   node modules/deals/scripts/syncPitchFields.js

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '..', '.env') });

const mongoose = require('mongoose');
const { syncPitchFields } = require('../services/pitchSync');

const DRY_RUN = process.argv.includes('--dry-run');
const show = (p) => `${p.pitched === true ? 'pitched' : p.pitched === false ? 'not pitched' : '-'} ${p.pitchedDate || ''} ${p.courseCategory || ''}`.trim();

async function run() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set — check backend/.env');
  await mongoose.connect(process.env.MONGO_URI);

  const r = await syncPitchFields({ dryRun: DRY_RUN });
  if (r.skipped) throw new Error('Zoho is not configured — check backend/.env');

  console.log(`Read ${r.listed} deal(s) from Bigin; ${r.changed.length} differ from the mirror, ${r.missing.length} pitched deal(s) missing from it.`);
  for (const c of r.changed.slice(0, 100)) console.log(`  ${c.zohoId}  ${c.name || ''}:  [${show(c.from)}] -> [${show(c.to)}]`);
  for (const m of r.missing.slice(0, 100)) console.log(`  missing ${m.zohoId}  ${m.name || ''}`);
  if (DRY_RUN) console.log('Dry run: nothing changed.');
  else console.log(`Updated ${r.updated}; added ${r.upserted}.`);
}

run()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
