// Remove deals deleted in Bigin from our Deal mirror — what the 15-minute deal
// poll does (services/dealPrune), run by hand.
//
//   node modules/deals/scripts/pruneDeletedDeals.js --dry-run   (from backend/)
//   node modules/deals/scripts/pruneDeletedDeals.js

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '..', '.env') });

const mongoose = require('mongoose');
const { pruneDeletedDeals } = require('../services/dealPrune');

const DRY_RUN = process.argv.includes('--dry-run');

async function run() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set — check backend/.env');
  await mongoose.connect(process.env.MONGO_URI);

  const r = await pruneDeletedDeals({ dryRun: DRY_RUN });
  if (r.skipped) throw new Error('Zoho is not configured — check backend/.env');

  console.log(`Bigin lists ${r.listed} deleted deal(s); ${r.deleted.length} still in the dashboard mirror.`);
  for (const d of r.deleted.slice(0, 50)) {
    console.log(`  ${d.zohoId}  ${d.outcome || '-'}  ${d.name || ''}`);
  }
  for (const d of r.restored) console.log(`  kept ${d.zohoId} ${d.name || ''} — edited in Bigin after it was deleted (restored)`);
  if (DRY_RUN) console.log(`Dry run: ${r.deleted.length} would be removed. Nothing changed.`);
  else console.log(`Removed ${r.deleted.length}; ${r.untagged} call(s) untagged, ${r.retagged} re-tagged.`);
}

run()
  .catch((err) => {
    console.error('Prune failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
