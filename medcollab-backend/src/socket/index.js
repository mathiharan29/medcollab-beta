/**
 * SOCKET.IO SERVER SETUP
 *
 * This is the central nervous system for real-time features.
 *
 * Connection lifecycle:
 * 1. Client connects with JWT in handshake auth
 * 2. We verify the JWT (same logic as HTTP auth middleware)
 * 3. We fetch the user's space memberships and join them to space rooms
 * 4. We register all event handlers (message, presence, etc.)
 * 5. On disconnect, presence handler cleans up
 *
 * Room architecture:
 *   user:<userId>          — Personal room (targeted notifications, DMs)
 *   space:<spaceId>        — Space room (presence updates, space-level events)
 *   channel:<channelId>    — Channel room (messages, typing indicators)
 *
 * Why three levels of rooms?
 * - user room: push a notification to ONE specific doctor
 * - space room: broadcast "Dr. Priya is now on call" to the whole department
 * - channel room: broadcast new messages only to people in that channel view
 *
 * This mirrors Slack's architecture: workspace events vs channel events.
 *
 * Socket auth:
 * JWT is passed in the handshake, not in every message.
 * This is the standard pattern. The token is verified once on connect.
 * If the token expires during a session, the client reconnects with a new token.
 *
 * Flutter implementation note:
 * socket_io_client package — connect with:
 *   IO.socket('wss://api.medcollab.com', OptionBuilder()
 *     .setTransports(['websocket'])
 *     .setAuth({'token': accessToken})
 *     .build())
 */

const { Server } = require('socket.io');
const { authenticateSocket } = require('../middleware/auth');
const { registerMessageHandlers } = require('./handlers/message.handler');
const { registerPresenceHandlers } = require('./handlers/presence.handler');
const { registerSpaceHandlers } = require('./handlers/space.handler');
const { registerCallHandlers } = require('./handlers/call.handler');
const { initSpaceRooms } = require('./spaceRooms');
const Space = require('../features/spaces/space.model');
const { SOCKET_EVENTS } = require('../constants');
const logger = require('../utils/logger');

let io; // Singleton — exported for use in controllers to emit events

/**
 * Initialise the Socket.io server
 * Called once from server.js, passed the HTTP server instance
 */
const initSocket = (httpServer) => {
  const isDev = process.env.NODE_ENV !== 'production';
  const allowedOrigins =
    process.env.ALLOWED_ORIGINS?.split(',').map((o) => o.trim()) || [];

  io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);

        if (isDev) {
          const isLocalDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(
            origin
          );
          if (isLocalDev) return callback(null, true);
        }

        if (allowedOrigins.includes(origin)) {
          return callback(null, true);
        }

        callback(new Error(`Socket CORS: origin ${origin} not allowed`));
      },
      methods: ['GET', 'POST'],
      credentials: true,
    },
    // Connection state recovery:
    // If a client briefly disconnects and reconnects within 2 minutes,
    // Socket.io will restore their rooms and replay missed events.
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000, // 2 minutes
      skipMiddlewares: true,
    },
    pingTimeout: 60000,   // Disconnect after 60s of no pong
    pingInterval: 25000,  // Send ping every 25s
  });

  // ── Authentication Middleware ──────────────────────────────────────────────
  // Runs before every connection is established
  io.use(async (socket, next) => {
    try {
      // JWT is passed in handshake.auth.token from the Flutter client
      const token = socket.handshake.auth?.token;

      const user = await authenticateSocket(token);

      // Attach user info to the socket object — available in all handlers.
      // Also mirror into socket.data so connection-state recovery can restore
      // identity when skipMiddlewares skips this middleware (FR-RT-07).
      socket.userId = user._id;
      socket.userName = user.name || 'Doctor';
      socket.data.userId = user._id.toString();
      socket.data.userName = socket.userName;

      next(); // Allow connection
    } catch (err) {
      logger.warn(`Socket auth rejected: ${err.message}`);
      next(new Error('Authentication failed')); // Reject connection
    }
  });

  // ── Connection Handler ─────────────────────────────────────────────────────
  io.on('connection', async (socket) => {
    const isRecovered = socket.recovered;
    if (!socket.userId && socket.data?.userId) {
      socket.userId = socket.data.userId;
      socket.userName = socket.data.userName || 'Doctor';
    }
    logger.socket(`Connected: ${socket.userName} (${socket.id})${isRecovered ? ' [recovered]' : ''}`);

    try {
      if (!socket.userId) {
        throw new Error('Socket identity missing after connect');
      }

      // ── Join Space Rooms ───────────────────────────────────────────────────
      // Fetch all spaces this user belongs to and join their rooms.
      // This allows space-level broadcasts (presence updates, announcements).
      const spaces = await Space.find(
        { 'members.userId': socket.userId, isActive: true },
        { _id: 1 } // Only need IDs
      ).lean();

      const spaceIds = spaces.map((s) => s._id.toString());
      socket.spaceIds = spaceIds;
      socket.data.spaceIds = spaceIds; // Attach for use in presence handler

      // Join each space room
      spaceIds.forEach((spaceId) => {
        socket.join(`space:${spaceId}`);
      });

      logger.socket(`${socket.userName} joined ${spaceIds.length} space rooms`);

      // ── Register Event Handlers ────────────────────────────────────────────
      // Always register on connection — including recovered sockets. Recovery
      // restores rooms/offset but not prior JS listeners (FR-RT-07).
      registerMessageHandlers(io, socket);
      registerPresenceHandlers(io, socket);
      registerSpaceHandlers(io, socket);
      registerCallHandlers(io, socket); // beta 12-14: voice / video calls
      // Future: registerHandoffHandlers(io, socket);

      // ── Acknowledge Successful Connection ──────────────────────────────────
      socket.emit(SOCKET_EVENTS.AUTHENTICATED, {
        userId: socket.userId,
        connectedAt: new Date().toISOString(),
        spaceCount: spaceIds.length,
      });

    } catch (err) {
      logger.error(`Socket setup error for ${socket.userName}: ${err.message}`);
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Connection setup failed' });
      socket.disconnect(true);
    }
  });

  require('../features/calls/call.service').setIO(io);
  logger.info('Socket.io initialised');
  initSpaceRooms(io);
  return io;
};

/**
 * Get the Socket.io instance
 * Used by REST controllers to emit events after DB operations:
 *
 *   const { getIO } = require('../socket');
 *   getIO().to(`channel:${channelId}`).emit('new_message', message);
 *
 * This is the critical bridge between REST (persistence) and Socket (broadcast).
 */
const getIO = () => {
  if (!io) {
    throw new Error('Socket.io not initialised. Call initSocket(server) first.');
  }
  return io;
};

/**
 * Emit a new_message event to a channel room
 * Called by the message controller after saving a message to MongoDB
 * @param {string} channelId
 * @param {object} message
 * @param {string[]} [alsoNotifyUserIds] user rooms (DM members) for open-chat fallback
 */
const emitNewMessage = (channelId, message, alsoNotifyUserIds = []) => {
  const doc =
    typeof message.toObject === 'function' ? message.toObject() : message;

  const sender = doc.senderId;
  const payload = {
    ...doc,
    _id: doc._id?.toString(),
    channelId: channelId.toString(),
    spaceId: doc.spaceId?.toString(),
    threadId: doc.threadId?.toString() || null,
    senderId: sender?._id
      ? {
          _id: sender._id.toString(),
          name: sender.name,
          displayTitle: sender.displayTitle,
          role: sender.role,
          avatarUrl: sender.avatarUrl,
        }
      : sender?.toString(),
    createdAt: doc.createdAt?.toISOString?.() ?? doc.createdAt,
    updatedAt: doc.updatedAt?.toISOString?.() ?? doc.updatedAt,
  };

  const io = getIO();
  io.to(`channel:${channelId}`).emit(SOCKET_EVENTS.NEW_MESSAGE, payload);

  // Fallback fan-out: viewers who never got join_channel still receive realtime.
  const seen = new Set();
  for (const raw of alsoNotifyUserIds) {
    const id = raw?.toString?.() || String(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    io.to(`user:${id}`).emit(SOCKET_EVENTS.NEW_MESSAGE, payload);
  }
};

/**
 * Emit a message_updated event (after edit)
 */
const emitMessageUpdated = (channelId, messageId, updates) => {
  getIO()
    .to(`channel:${channelId}`)
    .emit(SOCKET_EVENTS.MESSAGE_UPDATED, { messageId, ...updates });
};

/**
 * Emit a message_deleted event (after soft delete)
 */
const emitMessageDeleted = (channelId, messageId, alsoNotifyUserIds = []) => {
  const payload = {
    messageId: messageId?.toString?.() || messageId,
    channelId: channelId?.toString?.() || channelId,
    deletedAt: new Date(),
  };
  // Room + each member's personal room (same fan-out as new_message), so
  // the message also disappears for members who have not joined the room.
  let target = getIO().to(`channel:${channelId}`);
  for (const raw of alsoNotifyUserIds) {
    const id = raw?.toString?.() || String(raw);
    if (id) target = target.to(`user:${id}`);
  }
  target.emit(SOCKET_EVENTS.MESSAGE_DELETED, payload);
};

/**
 * Emit a notification to a specific user's personal room
 * Called by the notification service
 */
const emitNotification = (userId, notification) => {
  getIO()
    .to(`user:${userId}`)
    .emit(SOCKET_EVENTS.NEW_NOTIFICATION, notification);
};

module.exports = {
  initSocket,
  getIO,
  emitNewMessage,
  emitMessageUpdated,
  emitMessageDeleted,
  emitNotification,
  joinUserToSpaceRoom: require('./spaceRooms').joinUserToSpaceRoom,
  leaveUserFromSpaceRoom: require('./spaceRooms').leaveUserFromSpaceRoom,
};
