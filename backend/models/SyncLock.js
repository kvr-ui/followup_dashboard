const mongoose = require('mongoose');

// One document per source that people can sync by hand, `_id` its name ('bigin').
// It is the lock, the rate limit and the last result in one, in the database because
// beta and production share it: see services/biginSync.js.
const syncLockSchema = new mongoose.Schema({
  _id: String,
  status: { type: String, required: true }, // running | success | error
  full: Boolean, // the run is a full sync
  runId: String, // whose run this is, so an overtaken one cannot write its result
  startedAt: Date,
  heartbeatAt: Date, // moves while the run is alive
  finishedAt: Date,
  nextAllowedAt: Date, // no new run before this
  lastSyncedAt: Date, // start of the last run that worked: how old the data can be
  fullAt: Date, // start of the last full sync, whatever became of it
  fullNextAllowedAt: Date, // no new full sync before this
  throttled: Boolean, // the last run failed because Bigin refused us
  error: String,
  skipped: [String], // parts of a successful run that failed
});

module.exports = mongoose.model('SyncLock', syncLockSchema);
