const express = require('express');

const { listSales } = require('../controllers/salesController');
const { authenticate } = require('../../../middleware/auth');

const router = express.Router();

// Not requireAdmin: reps see their own sales. The controller scopes them.
router.use(authenticate);

router.get('/', listSales);

module.exports = router;
