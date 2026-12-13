/**
 * Support inbox — bugs & feature requests stored in MongoDB for the beta team.
 * Accessible only by authenticated users (write) + logged as SupportTicket.
 */

const mongoose = require('mongoose');
const asyncHandler = require('../../utils/asyncHandler');
const { respond } = require('../../utils/apiResponse');
const logger = require('../../utils/logger');
const { notifySupportTicket } = require('../../services/supportMail.service');

const ticketSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['bug', 'feature', 'feedback'],
      required: true,
      index: true,
    },
    title: { type: String, required: true, maxlength: 200 },
    description: { type: String, required: true, maxlength: 5000 },
    steps: { type: String, maxlength: 3000, default: '' },
    context: { type: String, maxlength: 3000, default: '' },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    userName: { type: String },
    userPhone: { type: String },
    status: {
      type: String,
      enum: ['open', 'triaged', 'closed'],
      default: 'open',
      index: true,
    },
  },
  { timestamps: true }
);

const SupportTicket =
  mongoose.models.SupportTicket ||
  mongoose.model('SupportTicket', ticketSchema);

const createBug = asyncHandler(async (req, res) => {
  const { title, description, steps } = req.body || {};
  if (!title?.trim() || !description?.trim()) {
    return respond.badRequest(res, 'Title and description are required');
  }

  const ticket = await SupportTicket.create({
    type: 'bug',
    title: String(title).trim().slice(0, 200),
    description: String(description).trim().slice(0, 5000),
    steps: steps ? String(steps).trim().slice(0, 3000) : '',
    userId: req.user._id,
    userName: req.user.name,
    userPhone: req.user.phone,
  });

  logger.info(`Support bug filed by ${req.user._id}: ${ticket.title}`);
  // Team inbox alert (beta 12-13, item 7) — after saving, never blocks.
  notifySupportTicket(ticket.toObject()).catch(() => {});
  return respond.created(res, 'Bug report received', {
    ticketId: ticket._id,
  });
});

const createFeature = asyncHandler(async (req, res) => {
  const { title, description, context } = req.body || {};
  if (!title?.trim() || !description?.trim()) {
    return respond.badRequest(res, 'Title and description are required');
  }

  const ticket = await SupportTicket.create({
    type: 'feature',
    title: String(title).trim().slice(0, 200),
    description: String(description).trim().slice(0, 5000),
    context: context ? String(context).trim().slice(0, 3000) : '',
    userId: req.user._id,
    userName: req.user.name,
    userPhone: req.user.phone,
  });

  logger.info(`Support feature filed by ${req.user._id}: ${ticket.title}`);
  // Team inbox alert (beta 12-13, item 7) — after saving, never blocks.
  notifySupportTicket(ticket.toObject()).catch(() => {});
  return respond.created(res, 'Feature request received', {
    ticketId: ticket._id,
  });
});

const createFeedback = asyncHandler(async (req, res) => {
  const { title, description } = req.body || {};
  if (!title?.trim() || !description?.trim()) {
    return respond.badRequest(res, 'Title and description are required');
  }

  const ticket = await SupportTicket.create({
    type: 'feedback',
    title: String(title).trim().slice(0, 200),
    description: String(description).trim().slice(0, 5000),
    userId: req.user._id,
    userName: req.user.name,
    userPhone: req.user.phone,
  });

  logger.info(`Support feedback filed by ${req.user._id}: ${ticket.title}`);
  // Team inbox alert (beta 12-13, item 7) — after saving, never blocks.
  notifySupportTicket(ticket.toObject()).catch(() => {});
  return respond.created(res, 'Feedback received', {
    ticketId: ticket._id,
  });
});

// ── App crash reports (beta 12-14, item 4) ──────────────────────────────────
// The app had no crash reporting: "pages crashing" could not be diagnosed.
// The app now sends uncaught Flutter/Dart errors here. One row per
// (doctor, error, app version, day) with a counter; kept 30 days. Only the
// error type/message and stack frames are stored — capped in size.
const crashSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    fingerprint: { type: String, required: true, maxlength: 64 },
    day: { type: String, required: true }, // YYYY-MM-DD (UTC)
    message: { type: String, maxlength: 500 },
    stack: { type: String, maxlength: 4000 },
    screen: { type: String, maxlength: 120, default: '' },
    appVersion: { type: String, maxlength: 40, default: '' },
    platform: { type: String, maxlength: 40, default: '' },
    fatal: { type: Boolean, default: false },
    count: { type: Number, default: 1 },
    lastAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
crashSchema.index({ userId: 1, fingerprint: 1, day: 1 }, { unique: true });
crashSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

const ClientCrash = mongoose.models.ClientCrash || mongoose.model('ClientCrash', crashSchema);

const clip = (v, n) => (v == null ? '' : String(v)).slice(0, n);

const reportCrash = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const message = clip(body.message, 500).trim();
  if (!message) return respond.badRequest(res, 'message is required');
  const stack = clip(body.stack, 4000);
  const appVersion = clip(body.appVersion, 40);
  const crypto = require('crypto');
  // Same error at the same place = same fingerprint (first stack frames).
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${message.split('\n')[0]}|${stack.split('\n').slice(0, 4).join('|')}|${appVersion}`)
    .digest('hex')
    .slice(0, 32);
  const day = new Date().toISOString().slice(0, 10);
  const row = await ClientCrash.findOneAndUpdate(
    { userId: req.user._id, fingerprint, day },
    {
      $setOnInsert: {
        message,
        stack,
        screen: clip(body.screen, 120),
        appVersion,
        platform: clip(body.platform, 40),
        fatal: body.fatal === true,
      },
      $inc: { count: 1 },
      $set: { lastAt: new Date() },
    },
    { upsert: true, returnDocument: 'after' }
  );
  if (row.count === 1) {
    logger.warn(`Client crash v${appVersion} [${clip(body.screen, 60)}]: ${message.split('\n')[0].slice(0, 200)}`);
  }
  return respond.ok(res, 'Crash report received', { id: row._id, count: row.count });
});

module.exports = { createBug, createFeature, createFeedback, reportCrash, SupportTicket, ClientCrash };
