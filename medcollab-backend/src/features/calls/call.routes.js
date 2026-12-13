/**
 * Calls REST (beta 12-14, item 7). Signalling itself runs on the socket
 * (socket/handlers/call.handler.js); these cover what the app needs before
 * or without a live socket.
 */
const express = require('express');
const { protect, requireOnboarding } = require('../../middleware/auth');
const asyncHandler = require('../../utils/asyncHandler');
const { respond } = require('../../utils/apiResponse');
const calls = require('./call.service');

const router = express.Router();
router.use(protect, requireOnboarding);

const sendError = (res, err) => {
  if (!(err instanceof calls.CallError)) throw err;
  if (err.code === 'forbidden') return respond.forbidden(res, err.message);
  if (err.code === 'not_found' || err.code === 'gone') return respond.notFound(res, err.message);
  return respond.badRequest(res, err.message);
};

/** @route GET /api/calls/ice-servers — STUN/TURN for the phone's WebRTC */
router.get('/ice-servers', asyncHandler(async (req, res) => {
  const data = await calls.iceServers();
  return respond.ok(res, 'ICE servers', data);
}));

/** @route GET /api/calls/:id — state of a call (participants only) */
router.get('/:id', asyncHandler(async (req, res) => {
  try {
    return respond.ok(res, 'Call', { call: await calls.getCall({ user: req.user, callId: req.params.id }) });
  } catch (err) {
    return sendError(res, err);
  }
}));

/** @route POST /api/calls/:id/decline — from the ringing notification */
router.post('/:id/decline', asyncHandler(async (req, res) => {
  try {
    return respond.ok(res, 'Call declined', { call: await calls.declineCall({ user: req.user, callId: req.params.id }) });
  } catch (err) {
    return sendError(res, err);
  }
}));

module.exports = router;
