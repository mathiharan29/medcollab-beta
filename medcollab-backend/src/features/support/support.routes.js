const express = require('express');
const { protect } = require('../../middleware/auth');
const supportController = require('./support.controller');

const router = express.Router();

router.use(protect);

/**
 * @route POST /api/support/bug
 * @desc  File a bug report (authenticated)
 */
router.post('/bug', supportController.createBug);

/**
 * @route POST /api/support/feature
 * @desc  File a feature request (authenticated)
 */
router.post('/feature', supportController.createFeature);

/**
 * @route POST /api/support/feedback
 * @desc  File general closed-beta feedback (authenticated)
 */
router.post('/feedback', supportController.createFeedback);

/**
 * @route POST /api/support/crash
 * @desc  App crash report (beta 12-14): { message, stack?, screen?,
 *        appVersion?, platform?, fatal? } — deduplicated per day, kept 30 days
 */
router.post('/crash', supportController.reportCrash);

module.exports = router;
