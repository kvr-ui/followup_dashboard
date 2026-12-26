const mongoose = require('mongoose');
const { PITCH_COMPLETION, LEAD_TEMPERATURE, COURSE_TRACKS } = require('../pitchReview/playbook');

// One AI review per pitched deal: how far the marked pitch got against the
// winning script, and what to say on the next call to close it.
//
// Lives only in this dashboard's database. Nothing here is ever written back to
// Bigin — the review reads Bigin (call notes) and writes nowhere else.
//
// Re-reviewed only when its inputs change: `inputsHash` fingerprints the calls,
// transcripts, Bigin call notes, deal fields, script and prompt it was built
// from, so an unchanged deal never pays for a second model call.

const stageSchema = new mongoose.Schema(
  {
    key: String,
    label: String,
    status: { type: String, enum: ['done', 'partial', 'missed', 'not_applicable'] },
    evidence: String,
  },
  { _id: false }
);

const pitchReviewSchema = new mongoose.Schema(
  {
    dealZohoId: { type: String, required: true, unique: true, index: true },
    contactId: { type: String, default: null },
    contactPhoneKey: { type: String, default: null, index: true },
    ownerEmail: { type: String, default: null, index: true },
    courseCategory: { type: String, default: null },
    // The student's level, and the product (playbook/products.json key) whose
    // script the review was judged against.
    courseTrack: { type: String, enum: COURSE_TRACKS, default: 'unknown' },
    product: { type: String, default: null, index: true },

    // Lifecycle of the review itself (not of the deal):
    //   pending                queued, never produced
    //   ready                  a review is available
    //   insufficient_evidence  no transcript and no usable notes — nothing to judge
    //   failed                 the last attempt failed; `error` says why
    status: {
      type: String,
      enum: ['pending', 'ready', 'insufficient_evidence', 'failed'],
      default: 'pending',
      index: true,
    },

    // THE FLAG — derived by rules in reviewer.js from the stage coverage, never
    // taken from the model directly, so it is reproducible and auditable.
    pitchCompletion: { type: String, enum: [...PITCH_COMPLETION, null], default: null, index: true },
    // 0-100, weighted stage coverage against the script (also computed here).
    scriptAdherence: { type: Number, default: null },
    leadTemperature: { type: String, enum: [...LEAD_TEMPERATURE, null], default: null },
    temperatureReason: { type: String, default: null },

    summary: { type: String, default: null },
    leadProfile: { type: mongoose.Schema.Types.Mixed, default: null },
    stages: { type: [stageSchema], default: [] },
    objections: { type: mongoose.Schema.Types.Mixed, default: [] },
    riskFlags: { type: [String], default: [] },
    nextCall: { type: mongoose.Schema.Types.Mixed, default: null },
    // Lines the compliance guard removed or rewrote in the model's output.
    complianceNotes: { type: [String], default: [] },

    evidence: {
      callsConsidered: { type: Number, default: 0 },
      transcribedCalls: { type: Number, default: 0 },
      notesConsidered: { type: Number, default: 0 },
      evidenceChars: { type: Number, default: 0 },
      lastActivityAt: { type: Date, default: null },
      _id: false,
    },

    // Earlier reviews of this deal, oldest first (service.js, historyPush): a
    // re-review replaces the fields above, so what it replaced is kept here.
    history: { type: [mongoose.Schema.Types.Mixed], default: [] },

    inputsHash: { type: String, default: null },
    scriptVersion: { type: String, default: null },
    promptVersion: { type: String, default: null },
    model: { type: String, default: null },
    usage: { type: mongoose.Schema.Types.Mixed, default: null },

    // Failures of THIS input set. Reset when the inputs change, so a deal that
    // could not be reviewed gets a fresh budget when a new call arrives.
    attempts: { type: Number, default: 0 },
    attemptsHash: { type: String, default: null },
    error: { type: String, default: null },

    // Single-flight lease: only one worker pays for a deal's review at a time.
    leaseAt: { type: Date, default: null },
    // Last time the inputs were compared (whether or not the model was called).
    checkedAt: { type: Date, default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PitchReview', pitchReviewSchema);
