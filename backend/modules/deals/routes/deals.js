// /api/deals — create a deal in Bigin's Sale pipeline and edit its pitch.
//
//   GET   /form-options   stages, Course Category options, pipeline name
//   POST  /               { phoneKey, dealName, stage, closingDate?, amount?,
//                           description?, pitched?, pitchedDate?, courseCategory? }
//   PATCH /:zohoId        { pitched?, pitchedDate?, courseCategory? }
//   GET   /pitch-report   pitches per rep / course, ?from&to&owner&course
//
// Auth only, no admin gate: reps create on their own leads and edit their own
// deals; admins on anything. The rules live in services/dealWrite.js. The pitch
// report shows an admin every rep, and a rep only their own pitches.

const express = require('express');
const { authenticate } = require('../../../middleware/auth');
const { buildPitchReport } = require('../services/pitchReport');
const { getDealFields } = require('../services/dealFields');
const { createDeal, updateDealPitch } = require('../services/dealWrite');
const zoho = require('../../../services/zoho');

const router = express.Router();

router.use(authenticate);

const send = (res) => ({ status, body }) => res.status(status).json(body);

router.get('/pitch-report', async (req, res) => {
  try {
    send(res)(await buildPitchReport(req.query, req.user));
  } catch (err) {
    console.error('[deals] pitch report failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to build the pitch report' });
  }
});

router.get('/form-options', async (req, res) => {
  if (!zoho.isConfigured()) {
    return res.status(503).json({ success: false, message: 'Bigin is not configured on this server' });
  }
  try {
    const meta = await getDealFields();
    res.json({
      success: true,
      pipeline: meta.pipeline.name,
      stages: meta.stages,
      courseCategories: meta.courseCategory ? meta.courseCategory.options : [],
      // Non-empty means a save would be refused — the form says why up front.
      missing: meta.missing,
    });
  } catch (err) {
    console.error('[deals] form-options:', err.message);
    res.status(503).json({ success: false, message: `Could not read Bigin's deal fields: ${err.message}` });
  }
});

router.post('/', async (req, res) => {
  try {
    send(res)(await createDeal(req.user, req.body || {}));
  } catch (err) {
    console.error('[deals] create failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to create the deal' });
  }
});

router.patch('/:zohoId', async (req, res) => {
  try {
    send(res)(await updateDealPitch(req.user, req.params.zohoId, req.body || {}));
  } catch (err) {
    console.error('[deals] update failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to update the deal' });
  }
});

module.exports = router;
