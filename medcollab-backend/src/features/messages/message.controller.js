/**
 * MESSAGE CONTROLLER
 *
 * Critical flow for sendMessage:
 * 1. Validate channel access
 * 2. Save message to MongoDB (persistence first)
 * 3. Emit socket event (broadcast to channel room)
 * 4. Update channel.lastMessage (sidebar preview)
 * 5. Send notifications (FCM + in-app inbox)
 *
 * Steps 3-5 happen AFTER the HTTP response is sent using res.json() +
 * fire-and-forget. This keeps message send latency under 100ms even
 * when FCM is slow.
 */

const Message = require('./message.model');
const ChatClear = require('./chatClear.model');
const { personalizeThreadSummaries } = require('../../utils/personalLastMessage');
const Notification = require('../notifications/notification.model');
const Channel = require('../channels/channel.model');
const Space = require('../spaces/space.model');
const User = require('../users/user.model');
const { respond } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const {
  resolveChannelAccess,
  assertMessageInChannel,
} = require('../../utils/channelAccess');
const { emitNewMessage, emitMessageUpdated, emitMessageDeleted } = require('../../socket');
const { notifyNewMessage, notifyMention } = require('../../services/notification.service');
const { MESSAGE_TYPES, MESSAGE_PRIORITY, PAGINATION, CHANNEL_TYPES } = require('../../constants');
const logger = require('../../utils/logger');

const formatDuration = (ms) => {
  const total = Math.round((Number(ms) || 0) / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const messagePreviewText = (message) =>
  message.content?.text?.slice(0, 200) ||
  (message.type === MESSAGE_TYPES.AUDIO
    ? `🎤 Voice message${message.content?.durationMs ? ` (${formatDuration(message.content.durationMs)})` : ''}`
    : null) ||
  (message.type === MESSAGE_TYPES.IMAGE || message.type === MESSAGE_TYPES.ECG
    ? '📷 Photo'
    : message.type === MESSAGE_TYPES.VIDEO
      ? '🎥 Video'
      : message.type === MESSAGE_TYPES.DOCUMENT
        ? '📎 Document'
        : message.type === MESSAGE_TYPES.HANDOFF
          ? '🔄 Handoff'
          : message.type === MESSAGE_TYPES.ALERT
            ? '⚠️ Alert'
            : null);

/**
 * Per-user filter: hides messages this user deleted "for me" and everything
 * up to their last "Clear chat" in this channel.
 */
const personalVisibility = async (userId, channelId) => {
  const cleared = await ChatClear.findOne({ userId, channelId }).select('clearedAt').lean();
  return {
    hiddenFor: { $ne: userId },
    ...(cleared ? { createdAt: { $gt: cleared.clearedAt } } : {}),
  };
};

/** Recompute channel.lastMessage after messages vanish. */
const refreshLastMessage = async (channelId) => {
  const previous = await Message.findOne({
    channelId,
    threadId: null,
    isDeleted: { $ne: true },
    'content.voiceMode': { $ne: true },
  })
    .sort({ createdAt: -1, _id: -1 })
    .populate('senderId', 'name')
    .lean();
  await Channel.updateOne(
    { _id: channelId },
    {
      $set: {
        lastMessage: previous
          ? {
              messageId: previous._id,
              text: messagePreviewText(previous),
              senderName: previous.senderId?.name || 'Doctor',
              type: previous.type,
              sentAt: previous.createdAt,
            }
          : { messageId: null, text: null, senderName: null, type: null, sentAt: null },
      },
    }
  );
};

/** Our own stored file behind a message mediaUrl (Cloudinary or local). */
const messageMediaPublicId = (mediaUrl) => {
  if (!mediaUrl) return null;
  let pathname;
  try {
    pathname = mediaUrl.startsWith('/') ? mediaUrl : new URL(mediaUrl).pathname;
  } catch {
    return null;
  }
  let id = null;
  if (pathname.startsWith('/uploads/')) {
    id = decodeURIComponent(pathname.slice('/uploads/'.length));
  } else {
    const at = pathname.indexOf('/medcollab/messages/');
    if (at >= 0) id = pathname.slice(at + 1).replace(/\.[^/.]+$/, '');
  }
  return id && id.startsWith('medcollab/messages/') && !id.includes('..') ? id : null;
};

/**
 * GET /api/channels/:channelId/messages
 * Cursor-based paginated message fetch — newest first, returned ascending
 */
const getMessages = asyncHandler(async (req, res) => {
  // The "clear chat" marker only needs the ids in the URL: fetch it together
  // with the access check (used only once access is confirmed).
  const validId = /^[a-f0-9]{24}$/i.test(String(req.params.channelId));
  const [access, visibility] = await Promise.all([
    resolveChannelAccess(req, res),
    validId ? personalVisibility(req.user._id, req.params.channelId) : null,
  ]);
  if (!access) return;

  const limit = Math.min(parseInt(req.query.limit) || PAGINATION.MESSAGES_LIMIT, 100);
  const before = req.query.before;

  const query = {
    channelId: req.params.channelId,
    threadId: null,          // Root messages only — threads fetched separately
    isDeleted: false,
    // Needl Voice is its own space: `?mode=voice` returns only voice-mode
    // clips; the normal chat never shows them.
    'content.voiceMode': req.query.mode === 'voice' ? true : { $ne: true },
    ...visibility,
  };

  // Cursor: fetch messages older than the given messageId
  if (before) query._id = { $lt: before };

  let messages = await Message.find(query)
    .sort({ _id: -1 })          // Newest first from DB
    .limit(limit + 1)           // Fetch one extra to know if there's more
    .select('-hiddenFor')
    .lean();

  const hasMore = messages.length > limit;
  if (hasMore) messages.pop();  // Remove the extra

  // Sender, and for DMs the read-receipt names (so clients don't show
  // "Colleague"). Two independent lookups run together: a single populate()
  // call with both paths resolves them one after the other.
  const people = 'name displayTitle role avatarUrl';
  if (messages.length > 0) {
    await Promise.all([
      Message.populate(messages, { path: 'senderId', select: people }),
      ...(access.channel.type === CHANNEL_TYPES.DIRECT
        ? [Message.populate(messages, { path: 'readBy.userId', select: people })]
        : []),
    ]);
  }

  // "N replies" must not count replies this user deleted for themselves.
  messages = await personalizeThreadSummaries(messages, req.user._id);

  // Return in ascending order (oldest → newest) for natural chat rendering
  messages.reverse();

  return respond.ok(res, 'Messages fetched', { messages, hasMore });
});

/**
 * POST /api/channels/:channelId/messages
 * Send a message to a channel
 */
const sendMessage = asyncHandler(async (req, res) => {
  const { clientMessageId: earlyKey } = req.body;
  // The resend lookup does not depend on the access result: run both at once
  // (one database round trip instead of two). Its answer is only used after
  // access is confirmed.
  const [access, earlyExisting] = await Promise.all([
    resolveChannelAccess(req, res),
    // Not populated here: that would make this branch two round trips long.
    // A resend is rare; populate only then.
    earlyKey && /^[a-f0-9]{24}$/i.test(String(req.params.channelId))
      ? Message.findOne({ senderId: req.user._id, channelId: req.params.channelId, clientMessageId: earlyKey })
      : null,
  ]);
  if (!access) return;
  const { channel, space } = access;
  if (earlyExisting) await earlyExisting.populate('senderId', 'name displayTitle role avatarUrl');

  // Enforce announcements-only restriction
  if (channel.onlyAdminsCanPost && space && !space.isAdmin(req.user._id)) {
    return respond.forbidden(res, 'Only admins can post in this channel');
  }

  let type = req.body.type || MESSAGE_TYPES.TEXT;
  const {
    content: rawContent,
    priority = MESSAGE_PRIORITY.NORMAL,
    threadId,
    mentions,
    replyToId,
    clientMessageId,
  } = req.body;

  // Idempotent resend (FR-AST-25): same sender + chat + key → the first copy,
  // with no second preview update, socket event or push.
  const findExisting = () =>
    Message.findOne({ senderId: req.user._id, channelId: channel._id, clientMessageId })
      .populate('senderId', 'name displayTitle role avatarUrl');
  if (clientMessageId && earlyExisting) {
    return respond.ok(res, 'Message already sent', { message: earlyExisting, duplicate: true });
  }

  // Forward (beta 11-26): copy the ORIGINAL message the caller can read —
  // its real text, photo, file or voice note — tagged "Forwarded from …",
  // instead of pasting a vocle:// link and a storage URL as text. The copy
  // comes from the stored source, never from the client's body.
  let forwarded = null;
  let forwardedContent = null;
  if (req.body.forwardOf) {
    const srcChannelId = String(req.body.forwardOf.channelId || '');
    const srcId = String(req.body.forwardOf.messageId || '');
    const isId = (v) => /^[a-f0-9]{24}$/i.test(v);
    if (!isId(srcChannelId) || !isId(srcId)) return respond.badRequest(res, 'Invalid message to forward');
    const { canAccessChannel } = require('../../utils/channelAccess');
    if (!(await canAccessChannel(req.user._id, srcChannelId))) {
      return respond.forbidden(res, 'You cannot forward from that chat');
    }
    const src = await Message.findOne({
      _id: srcId,
      channelId: srcChannelId,
      isDeleted: { $ne: true },
      hiddenFor: { $ne: req.user._id },
    }).populate('senderId', 'name displayTitle').lean();
    if (!src || [MESSAGE_TYPES.SYSTEM, MESSAGE_TYPES.HANDOFF].includes(src.type)) {
      return respond.notFound(res, 'That message is no longer available');
    }
    const {
      systemEvent: _a, targetUserIds: _b, movedToChannelId: _c, transcript: _d, transcriptStatus: _e, voiceMode: _f,
      ...copy
    } = src.content || {};
    type = src.type;
    forwardedContent = src.type === MESSAGE_TYPES.AUDIO ? { ...copy, voiceMode: false } : copy;
    const author = src.senderId && typeof src.senderId === 'object'
      ? [src.senderId.displayTitle, src.senderId.name].filter(Boolean).join(' ').trim() || src.senderId.name
      : null;
    // Forwarding a forward keeps the original author and source.
    forwarded = src.forwarded?.fromName
      ? src.forwarded
      : {
          fromName: author || 'Doctor',
          fromUserId: src.senderId?._id || src.senderId || null,
          sourceChannelId: src.channelId,
          sourceMessageId: src._id,
        };
  }

  // Persist trimmed text so route length checks match Mongo maxlength.
  // Server-only fields (activity lines) can never come from a client.
  const {
    systemEvent: _se, targetUserIds: _tu, movedToChannelId: _mv, ...clientContent
  } = rawContent || {};
  if (type !== MESSAGE_TYPES.AUDIO) {
    delete clientContent.transcript;
    delete clientContent.transcriptStatus;
    delete clientContent.voiceMode;
  } else {
    // Always explicit for audio, so every client can tell a Needl Voice clip
    // (voice space) from a chat voice note (normal chat).
    clientContent.voiceMode = clientContent.voiceMode === true;
  }
  const content = forwardedContent ? forwardedContent :
    rawContent && typeof clientContent.text === 'string'
      ? { ...clientContent, text: clientContent.text.trim() }
      : rawContent ? clientContent : rawContent;

  // Validate media URLs point to trusted domains or this server's uploads.
  if (content?.mediaUrl) {
    const allowedHosts = ['res.cloudinary.com', 'cloudinary.com'];
    const rawMediaUrl = String(content.mediaUrl);
    if (!rawMediaUrl.startsWith('/uploads/')) {
      try {
        const parsed = new URL(rawMediaUrl);
        const host = parsed.hostname.toLowerCase();
        const ownHosts = new Set(
          [req.hostname, req.get('host')?.split(':')[0]]
            .filter(Boolean)
            .map((value) => value.toLowerCase())
        );
        if (process.env.API_BASE_URL) {
          try {
            ownHosts.add(new URL(process.env.API_BASE_URL).hostname.toLowerCase());
          } catch {
            // Invalid configuration is handled by startup validation.
          }
        }
        const isCloudinary =
          parsed.protocol === 'https:' &&
          allowedHosts.some((allowed) => host === allowed || host.endsWith('.' + allowed));
        const isLocalUpload =
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.pathname.startsWith('/uploads/') &&
          (host === 'localhost' || host === '127.0.0.1' || ownHosts.has(host));
        if (!isCloudinary && !isLocalUpload) {
          return respond.badRequest(res, 'Media URL must point to a trusted host');
        }
      } catch {
        return respond.badRequest(res, 'Invalid media URL');
      }
    }
  }

  // Thread parent must live in this same channel (VR-S1).
  if (threadId) {
    const threadParent = await Message.findOne({
      _id: threadId,
      channelId: channel._id,
      isDeleted: { $ne: true },
    }).select('_id type threadId');
    if (!threadParent) {
      return respond.badRequest(res, 'Thread parent not found in this chat');
    }
    // Threads hang off real messages only (not "X added Y", not a reply).
    if (threadParent.type === MESSAGE_TYPES.SYSTEM) {
      return respond.badRequest(res, 'Cannot start a thread on group activity');
    }
    if (threadParent.threadId) {
      return respond.badRequest(res, 'Reply in the original thread');
    }
  }

  // WhatsApp-style quote: parent must be in this channel (root or any).
  let replyTo = undefined;
  if (replyToId) {
    const parent = await Message.findOne({
      _id: replyToId,
      channelId: channel._id,
    })
      .populate('senderId', 'name displayTitle')
      .lean();
    if (!parent) {
      return respond.badRequest(res, 'Quoted message not found in this chat');
    }
    const parentSender = parent.senderId;
    const senderName =
      (parentSender && typeof parentSender === 'object'
        ? [parentSender.displayTitle, parentSender.name].filter(Boolean).join(' ').trim() ||
          parentSender.name
        : null) || 'Doctor';
    const preview =
      parent.content?.text?.slice(0, 120) ||
      (parent.type === MESSAGE_TYPES.IMAGE || parent.type === MESSAGE_TYPES.ECG
        ? 'Photo'
        : parent.type === MESSAGE_TYPES.VIDEO
          ? 'Video'
          : parent.type === MESSAGE_TYPES.DOCUMENT
          ? parent.content?.fileName || 'Document'
          : parent.type === MESSAGE_TYPES.HANDOFF
            ? 'Handoff'
            : parent.type === MESSAGE_TYPES.AUDIO
              ? 'Voice message'
              : 'Message');
    replyTo = {
      messageId: parent._id,
      senderId: parentSender?._id || parentSender || null,
      senderName,
      text: preview,
      type: parent.type,
    };
  }

  // Emergency channel always gets emergency priority
  const effectivePriority = channel.type === CHANNEL_TYPES.EMERGENCY
    ? MESSAGE_PRIORITY.EMERGENCY
    : priority;

  let message;
  try {
    message = await Message.create({
      channelId: channel._id,
      spaceId: channel.spaceId || null,
      senderId: req.user._id,
      type,
      content,
      priority: effectivePriority,
      threadId: threadId || null,
      ...(replyTo ? { replyTo } : {}),
      mentions: mentions || [],
      ...(clientMessageId ? { clientMessageId } : {}),
      ...(forwarded ? { forwarded } : {}),
    });
  } catch (err) {
    // Two identical requests raced past the lookup: the unique index lets
    // exactly one win; the other returns the winner.
    if (clientMessageId && err?.code === 11000) {
      const existing = await findExisting();
      if (existing) return respond.ok(res, 'Message already sent', { message: existing, duplicate: true });
    }
    throw err;
  }

  // Sidebar preview must be ready before HTTP response so immediate list
  // reloads don't still show "No messages yet". The sender (for the response
  // and socket broadcast), the preview and the thread reply count are
  // independent: run them together, one round trip in total.
  const lastMessageText = messagePreviewText(message);
  const pending = [message.populate('senderId', 'name displayTitle role avatarUrl')];

  if (message.content?.voiceMode === true) {
    // Needl Voice keeps its own "last clip"; the chat preview is untouched.
    pending.push(Channel.updateOne({ _id: channel._id }, {
      lastVoice: {
        messageId: message._id,
        senderName: req.user.name,
        durationMs: message.content?.durationMs || null,
        sentAt: message.createdAt,
      },
    }));
  } else {
    pending.push(Channel.updateOne({ _id: channel._id }, {
      lastMessage: {
        messageId: message._id,
        text: lastMessageText,
        senderName: req.user.name,
        type,
        sentAt: message.createdAt,
      },
    }));
  }
  if (threadId) {
    // Reply count before the response, so reopening the chat right away
    // never shows a stale "N replies". Never touch a foreign parent (VR-S1).
    pending.push(Message.updateOne(
      { _id: threadId, channelId: channel._id },
      {
        $inc: { replyCount: 1 },
        lastReply: {
          senderId: req.user._id,
          senderName: req.user.name,
          text: content?.text?.slice(0, 100) || messagePreviewText(message)?.slice(0, 100) || null,
          sentAt: message.createdAt,
        },
      }
    ));
  }
  await Promise.all(pending);

  // ── HTTP response first ─────────────────────────────────────────────────────
  respond.created(res, 'Message sent', { message });

  // ── Async side-effects (fire and forget after response) ────────────────────
  setImmediate(async () => {
    try {
      const { resolveMessageAudienceIds } = require('../../utils/channelAccess');
      // Private channels must not fan out to the whole space (VR-S8).
      const recipientIds = resolveMessageAudienceIds(channel, space);

      // Socket first so open chats update immediately.
      emitNewMessage(
        channel._id.toString(),
        message.toObject(),
        recipientIds
      );

      // Live "N replies": clients bump the root from the new_message above
      // (threadId set), so no separate message_updated is sent here.

      // One snapshot of who is reading the chat, taken when it was sent,
      // for both the message and the mention notifications.
      const { getUserIdsViewingChannel } = require('../../socket/channelViewers');
      const viewing = await getUserIdsViewingChannel(channel._id);

      await notifyNewMessage({
        recipientIds,
        message: message.toObject(),
        sender: req.user,
        channel,
        viewing,
      });

      if (mentions?.length > 0) {
        await notifyMention({
          mentionedUserIds: mentions,
          message: message.toObject(),
          sender: req.user,
          channel,
          viewing,
        });
      }
    } catch (err) {
      logger.error(`Post-send side-effects failed: ${err.message}`);
    }
  });
});

/**
 * GET /api/channels/:channelId/messages/:id/thread
 * Fetch the root message + all its threaded replies
 */
const getThread = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const visibility = await personalVisibility(req.user._id, access.channel._id);

  // The root obeys the same per-user rules as the timeline: a root this
  // user deleted for themselves, or one from before their Clear chat, is
  // "not found" for them — opening the thread directly must not reveal it.
  let rootMessage = await Message.findOne({
    _id: req.params.id,
    ...visibility,
  })
    .populate('senderId', 'name displayTitle role avatarUrl')
    .select('-hiddenFor')
    .lean();

  if (!rootMessage) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(rootMessage, req.params.channelId, res)) return;
  [rootMessage] = await personalizeThreadSummaries([rootMessage], req.user._id);

  const limit = Math.min(parseInt(req.query.limit) || 50, 100);
  const before = req.query.before;

  const threadQuery = {
    channelId: access.channel._id,
    $or: [
      { threadId: rootMessage._id },
      { threadId: rootMessage._id.toString() },
    ],
    isDeleted: false,
    ...visibility,
  };
  if (before) threadQuery._id = { $lt: before };

  const replies = await Message.find(threadQuery)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .populate('senderId', 'name displayTitle role avatarUrl')
    .select('-hiddenFor')
    .lean();

  const hasMore = replies.length > limit;
  if (hasMore) replies.pop();
  replies.reverse();

  return respond.ok(res, 'Thread fetched', { rootMessage, replies, hasMore });
});

/**
 * POST /api/channels/:channelId/messages/:id/reply
 * Reply to a thread (sets threadId automatically)
 */
const replyToThread = asyncHandler(async (req, res, next) => {
  req.body.threadId = req.params.id;
  return sendMessage(req, res, next);
});

/**
 * PUT /api/channels/:channelId/messages/:id
 * Edit a message's text (sender only, text messages only)
 */
const editMessage = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const message = await Message.findById(req.params.id);
  if (!message) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(message, req.params.channelId, res)) return;
  if (message.senderId.toString() !== req.user._id.toString()) {
    return respond.forbidden(res, 'You can only edit your own messages');
  }
  if (message.type !== MESSAGE_TYPES.TEXT) {
    return respond.badRequest(res, 'Only text messages can be edited');
  }

  message.content.text = String(req.body.content?.text ?? '').trim();
  message.isEdited = true;
  message.editedAt = new Date();
  await message.save();

  emitMessageUpdated(req.params.channelId, message._id, {
    content: message.content,
    isEdited: true,
    editedAt: message.editedAt,
  });

  return respond.ok(res, 'Message updated', { message });
});

/**
 * DELETE /api/channels/:channelId/messages/:id?scope=everyone|me
 *
 * scope=me (any member, any message): hides it from the caller only.
 * scope=everyone (default; sender or space admin): permanently removes the
 * message from the database together with its thread replies, their stored
 * media and the alerts that pointed at them, then tells every open client.
 */
const deleteMessage = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const scope = req.query.scope === 'me' ? 'me' : 'everyone';

  const message = await Message.findById(req.params.id);
  if (!message) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(message, req.params.channelId, res)) return;

  if (scope === 'me') {
    await Message.updateOne(
      { _id: message._id },
      { $addToSet: { hiddenFor: req.user._id } }
    );
    return respond.ok(res, 'Message deleted for you', { scope, deletedIds: [String(message._id)] });
  }

  // Activity lines ("X removed Y") are a record, not someone's message.
  if (message.type === MESSAGE_TYPES.SYSTEM) {
    return respond.badRequest(res, 'Group activity cannot be deleted');
  }

  const isSender = message.senderId.toString() === req.user._id.toString();
  const isAdmin  = access.space?.isAdmin(req.user._id);

  if (!isSender && !isAdmin) {
    return respond.forbidden(res, 'You can only delete your own messages for everyone');
  }

  // A root takes its whole thread with it.
  const replies = message.threadId
    ? []
    : await Message.find({ channelId: message.channelId, threadId: message._id })
        .select('_id content.mediaUrl')
        .lean();
  const doomed = [message, ...replies];
  const doomedIds = doomed.map((m) => m._id);

  await Message.deleteMany({ _id: { $in: doomedIds }, channelId: message.channelId });

  // Files are removed after the rows, best effort (a CDN hiccup must not
  // leave the message visible).
  for (const m of doomed) {
    const publicId = messageMediaPublicId(m.content?.mediaUrl);
    if (!publicId) continue;
    try {
      const { deleteStoredMedia } = require('../media/media.controller');
      await deleteStoredMedia(publicId);
    } catch (err) {
      logger.warn(`Media cleanup failed for deleted message: ${err.message}`);
    }
  }

  await Promise.all([
    Notification.deleteMany({
      $or: [
        { 'metadata.messageId': { $in: doomedIds } },
        { referenceType: 'Message', referenceId: { $in: doomedIds } },
      ],
    }),
    Message.updateMany(
      { channelId: message.channelId, 'replyTo.messageId': { $in: doomedIds } },
      { $set: { 'replyTo.text': 'This message was deleted' } }
    ),
    Channel.updateOne(
      { _id: message.channelId },
      { $pull: { pinnedMessages: { messageId: { $in: doomedIds } } } }
    ),
  ]);

  if (message.threadId) {
    // A deleted reply leaves the root's "N replies" / last reply accurate.
    const remaining = await Message.find({ channelId: message.channelId, threadId: message.threadId, isDeleted: { $ne: true } })
      .sort({ createdAt: -1 })
      .populate('senderId', 'name')
      .lean();
    const last = remaining[0];
    await Message.updateOne(
      { _id: message.threadId, channelId: message.channelId },
      {
        $set: {
          replyCount: remaining.length,
          lastReply: last
            ? {
                senderId: last.senderId?._id || last.senderId,
                senderName: last.senderId?.name || 'Doctor',
                text: messagePreviewText(last)?.slice(0, 100) || null,
                sentAt: last.createdAt,
              }
            : null,
        },
      }
    );
    emitMessageUpdated(req.params.channelId, message.threadId, {
      replyCount: remaining.length,
    });
  }

  const channel = await Channel.findById(message.channelId).select('lastMessage');
  if (
    channel?.lastMessage?.messageId &&
    doomedIds.some((id) => String(id) === String(channel.lastMessage.messageId))
  ) {
    await refreshLastMessage(message.channelId);
  }

  const { resolveMessageAudienceIds } = require('../../utils/channelAccess');
  const audience = resolveMessageAudienceIds(access.channel, access.space);
  for (const id of doomedIds) {
    emitMessageDeleted(req.params.channelId, id, audience);
  }

  return respond.ok(res, 'Message deleted for everyone', {
    scope,
    deletedIds: doomedIds.map(String),
  });
});

/**
 * PATCH /api/channels/:channelId/messages/:id/transcript
 * Needl Voice (issue 13): transcripts are made on the sender's phone (the
 * audio never goes to a speech service from the server) and attached here.
 */
const setTranscript = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;
  const message = await Message.findById(req.params.id);
  if (!message) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(message, req.params.channelId, res)) return;
  if (message.senderId.toString() !== req.user._id.toString()) {
    return respond.forbidden(res, 'Only the sender can add a transcript');
  }
  if (message.type !== MESSAGE_TYPES.AUDIO) {
    return respond.badRequest(res, 'Only voice messages have transcripts');
  }
  const status = req.body.status;
  const text = status === 'done' ? String(req.body.transcript || '').trim() : '';
  message.content.transcript = text || undefined;
  message.content.transcriptStatus = status === 'done' && !text ? 'unavailable' : status;
  message.markModified('content');
  await message.save();

  emitMessageUpdated(req.params.channelId, message._id, { content: message.content });
  return respond.ok(res, 'Transcript saved', { message });
});

/**
 * POST /api/channels/:channelId/messages/clear
 * "Clear chat" for the caller only; new messages still arrive.
 */
const clearChat = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;
  const clearedAt = new Date();
  await ChatClear.findOneAndUpdate(
    { userId: req.user._id, channelId: access.channel._id },
    { $set: { clearedAt } },
    { upsert: true }
  );
  return respond.ok(res, 'Chat cleared', { clearedAt });
});

/**
 * POST /api/channels/:channelId/messages/:id/react
 * Toggle an emoji reaction
 */
const toggleReaction = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const message = await Message.findById(req.params.id);
  if (!message) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(message, req.params.channelId, res)) return;
  if (message.isDeleted) return respond.badRequest(res, 'Cannot react to a deleted message');
  if (message.type === MESSAGE_TYPES.SYSTEM) {
    return respond.badRequest(res, 'Cannot react to group activity');
  }

  // `active` (optional): true = add, false = remove — lets a client send the
  // state it shows, so a repeated tap can never flip it back by accident.
  const want = typeof req.body.active === 'boolean' ? req.body.active : undefined;
  let reactions;
  try {
    reactions = await Message.setReaction(message._id, req.body.emoji, req.user._id, want);
  } catch (err) {
    if (err.statusCode === 400) return respond.badRequest(res, err.message);
    throw err;
  }

  // Broadcast updated reactions to channel room
  emitMessageUpdated(req.params.channelId, message._id, { reactions });

  return respond.ok(res, 'Reaction updated', { reactions });
});

/**
 * POST /api/channels/:channelId/messages/read
 * Mark messages as read (DMs only — updates readBy array)
 */
const markAsRead = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const { channel } = access;
  if (channel.type !== CHANNEL_TYPES.DIRECT) {
    return respond.badRequest(res, 'Read receipts only apply to direct messages');
  }

  // Honour privacy: user opted out of read receipts
  if (req.user.notifications?.readReceiptsEnabled === false) {
    return respond.ok(res, 'Read receipts disabled — skipped');
  }

  const { messageIds } = req.body;

  await Message.updateMany(
    {
      _id: { $in: messageIds },
      channelId: channel._id,
      'readBy.userId': { $ne: req.user._id }, // Skip already-read
    },
    {
      $push: { readBy: { userId: req.user._id, readAt: new Date() } },
    }
  );

  return respond.ok(res, 'Messages marked as read');
});

/**
 * POST /api/channels/:channelId/messages/:id/played
 * The caller listened to a voice message (beta 12-13) — WhatsApp's blue
 * microphone. Idempotent: the first play is kept. Never the sender's own
 * message. Honours "read receipts off" (no record, still 200).
 */
const markPlayed = asyncHandler(async (req, res) => {
  const access = await resolveChannelAccess(req, res);
  if (!access) return;

  const message = await Message.findById(req.params.id).select('channelId senderId type isDeleted playedBy');
  if (!message) return respond.notFound(res, 'Message not found');
  if (!assertMessageInChannel(message, req.params.channelId, res)) return;
  if (message.type !== MESSAGE_TYPES.AUDIO || message.isDeleted) {
    return respond.badRequest(res, 'Only voice messages can be marked as played');
  }
  if (String(message.senderId) === String(req.user._id)) {
    return respond.ok(res, 'Own message — not recorded', { playedBy: message.playedBy || [] });
  }
  if (req.user.notifications?.readReceiptsEnabled === false) {
    return respond.ok(res, 'Read receipts disabled — skipped', { playedBy: message.playedBy || [] });
  }

  const now = new Date();
  // Atomic and idempotent: only adds the caller if not already there; a
  // played voice message is also seen (DM read receipt).
  const updated = await Message.findOneAndUpdate(
    { _id: message._id, 'playedBy.userId': { $ne: req.user._id } },
    { $push: { playedBy: { userId: req.user._id, playedAt: now } } },
    { returnDocument: 'after', projection: { playedBy: 1 } }
  ).lean();
  if (access.channel.type === CHANNEL_TYPES.DIRECT) {
    await Message.updateOne(
      { _id: message._id, 'readBy.userId': { $ne: req.user._id } },
      { $push: { readBy: { userId: req.user._id, readAt: now } } }
    );
  }
  const playedBy = (updated || (await Message.findById(message._id).select('playedBy').lean()))?.playedBy || [];
  if (updated) emitMessageUpdated(req.params.channelId, message._id, { playedBy });
  return respond.ok(res, 'Voice message played', { playedBy });
});

module.exports = {
  getMessages, sendMessage, getThread, replyToThread,
  editMessage, deleteMessage, toggleReaction, markAsRead, clearChat,
  setTranscript, personalVisibility, markPlayed,
};
