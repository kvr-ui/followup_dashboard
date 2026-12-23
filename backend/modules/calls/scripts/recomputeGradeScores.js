// Correct saved call grades whose score is not the sum of their criteria.
//
//   node modules/calls/scripts/recomputeGradeScores.js            # dry run — counts and examples
//   node modules/calls/scripts/recomputeGradeScores.js --apply    # write the corrected scores
//
// Why this exists: the grader used to save the model's own "total" as the call's score.
// That arithmetic was wrong on about a quarter of grades (criteria adding up to 90 saved
// as 100), and some answers scored a criterion over its maximum or mixed in criteria
// from the other rubric. grader.js now computes the score itself (applyRubric); this
// script applies the same rule to grades saved before that fix.
//
// Costs nothing: no model call — it recomputes from the criterion scores already saved.
// Safe to re-run: an already-correct grade is left alone.
// Never touches a grade an admin set by hand (gradedBy: 'admin').
// The model's original total is kept in grade.breakdown.modelTotal, so every change can
// be audited or undone.
require('dotenv').config();

const mongoose = require('mongoose');
const connectDB = require('../../../config/db');
const Call = require('../models/Call');
const { applyRubric } = require('../services/grader');

const APPLY = process.argv.includes('--apply');
const BATCH = 500;

/** The corrected { score, scores } for a saved grade, or null if it is already right. */
function correction(grade) {
  const b = grade.breakdown || {};
  const fixed = applyRubric({ call_type: b.callType, scores: b.scores, total: grade.score });
  if (!fixed || (fixed.total === grade.score && JSON.stringify(fixed.scores) === JSON.stringify(b.scores))) {
    return null;
  }
  return { score: fixed.total, scores: fixed.scores };
}

async function run() {
  await connectDB();

  const cursor = Call.find({
    'grade.score': { $ne: null },
    'grade.breakdown.scores': { $type: 'object' },
    'grade.gradedBy': { $ne: 'admin' },
  })
    .select('_id leadName grade')
    .lean()
    .cursor();

  let seen = 0;
  let scoreChanged = 0;
  let detailOnly = 0; // criteria tidied (cap / stray keys) but the score was already right
  let up = 0;
  let down = 0;
  const examples = [];
  let ops = [];
  let written = 0;

  const flush = async () => {
    if (!ops.length) return;
    const res = await Call.bulkWrite(ops, { ordered: false });
    written += res.modifiedCount;
    ops = [];
  };

  for await (const call of cursor) {
    seen += 1;
    const fix = correction(call.grade);
    if (!fix) continue;

    if (fix.score !== call.grade.score) {
      scoreChanged += 1;
      if (fix.score > call.grade.score) up += 1;
      else down += 1;
      if (examples.length < 10) {
        examples.push(`  ${String(call.grade.score).padStart(3)} → ${String(fix.score).padStart(3)}  ${call.leadName || call._id}`);
      }
    } else {
      detailOnly += 1;
    }

    if (APPLY) {
      ops.push({
        updateOne: {
          // Guarded on the grade we read: a call re-graded meanwhile is left alone.
          filter: { _id: call._id, 'grade.score': call.grade.score, 'grade.gradedAt': call.grade.gradedAt ?? null },
          update: {
            $set: {
              'grade.score': fix.score,
              'grade.breakdown.scores': fix.scores,
              // Keep the FIRST original total if the script is ever re-run.
              'grade.breakdown.modelTotal': call.grade.breakdown.modelTotal ?? call.grade.score,
            },
          },
        },
      });
      if (ops.length >= BATCH) await flush();
    }
  }
  if (APPLY) await flush();

  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} | ${seen} AI-graded call(s) checked`);
  console.log(`  score corrected:      ${scoreChanged}  (${down} lowered, ${up} raised)`);
  console.log(`  criteria tidied only: ${detailOnly}  (score already right)`);
  console.log(`  already correct:      ${seen - scoreChanged - detailOnly}`);
  if (examples.length) console.log(`\nExamples (old → new):\n${examples.join('\n')}`);

  if (!APPLY) {
    console.log('\nDry run — nothing written. Re-run with --apply to save the corrected scores.');
    return;
  }
  console.log(`\nUpdated ${written} call(s).`);
}

if (require.main === module) {
  run()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { correction };
