const express = require('express');
const { authenticate, requireAdmin } = require('../middleware/auth');
const biginSync = require('../services/biginSync');

const router = express.Router();

// Any logged-in user. A sync brings in everybody's records but returns none of them:
// what a rep may see is still decided by the endpoint that lists it.
router.use(authenticate);

/** GET /api/bigin/sync — is a sync running, how did the last end, how old is the data. */
router.get('/', async (req, res) => {
  try {
    return res.json({ success: true, ...(await biginSync.status()) });
  } catch (err) {
    console.error('[bigin sync] status failed:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to read the sync status' });
  }
});

/**
 * POST /api/bigin/sync — the Sync Bigin button. Answers 202 at once; watch the GET for
 * the end. Joining a run already out, or arriving within a minute of the last one, is a
 * success: either way current data is about to show.
 */
const start = (options) => async (req, res) => {
  if (!biginSync.isConfigured()) {
    return res.status(503).json({ success: false, message: 'Bigin is not connected on this server.' });
  }
  try {
    const r = await biginSync.start(options);
    if (r.state === 'wait') {
      res.set('Retry-After', String(Math.ceil(r.waitMs / 1000)));
      return res.status(429).json({ success: false, message: r.message });
    }
    return res.status(202).json({ success: true, state: r.state });
  } catch (err) {
    console.error('[bigin sync] start failed:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to start the sync' });
  }
};
router.post('/', start({ full: false }));

/** POST /api/bigin/sync/full — read everything again. Admins, once every 30 minutes. */
router.post('/full', requireAdmin, start({ full: true }));

module.exports = router;
