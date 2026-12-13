/**
 * APP.JS — Express Application
 *
 * This file creates and configures the Express app.
 * It does NOT start the server (that's server.js).
 *
 * Separation of app and server exists because:
 * 1. Testing: import app without starting a real server
 * 2. Clarity: middleware config vs server startup are different concerns
 *
 * Middleware order matters in Express.
 * The stack executes top-to-bottom for every request:
 *
 * 1. helmet       — Sets security HTTP headers (first, always)
 * 2. cors         — Handles cross-origin requests
 * 3. globalLimiter— Rate limiting before anything expensive runs
 * 4. morgan       — HTTP request logging
 * 5. json parser  — Parse request body
 * 6. routes       — Feature route handlers
 * 7. 404 handler  — Catches unmatched routes
 * 8. error handler— Global error catch-all (must be last)
 */

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');

const { globalLimiter } = require('./middleware/rateLimiter');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const logger = require('./utils/logger');

// ── Feature Routes ────────────────────────────────────────────────────────────
const authRoutes = require('./features/auth/auth.routes');
const userRoutes = require('./features/users/user.routes');
const spaceRoutes = require('./features/spaces/space.routes');
const { spaceChannelRouter, channelRouter } = require('./features/channels/channel.routes');
const messageRoutes = require('./features/messages/message.routes');
const { handoffRouter, spaceHandoffRouter } = require('./features/handoffs/handoff.routes');
const mediaRoutes = require('./features/media/media.routes');
const notificationRoutes = require('./features/notifications/notification.routes');
const searchRoutes = require('./features/search/search.routes');
const devRoutes = require('./features/dev/dev.routes');
const supportRoutes = require('./features/support/support.routes');
const messageRequestRoutes = require('./features/message-requests/messageRequest.routes');
const adminRoutes = require('./features/admin/admin.routes');

const app = express();

// Railway / reverse-proxy: correct client IP for rate limiting and logs.
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ── Security Middleware ───────────────────────────────────────────────────────
/**
 * Helmet sets ~14 security-related HTTP headers automatically.
 * Protects against common web vulnerabilities:
 * - XSS (Cross-Site Scripting)
 * - Clickjacking
 * - MIME type sniffing
 * - Information leakage (removes X-Powered-By: Express)
 */
app.use(helmet());

/**
 * CORS — Cross-Origin Resource Sharing
 * For the mobile app, CORS is not strictly necessary (apps don't have origins).
 * But when we add the web dashboard later, this will matter.
 */
const corsOptions = {
  origin: (origin, callback) => {
    // Mobile apps, curl, Postman — no Origin header
    if (!origin) return callback(null, true);

    const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(',').map((o) => o.trim()) || [];

    // Dev: allow any localhost / 127.0.0.1 port (Flutter web, Vite, etc.)
    if (process.env.NODE_ENV !== 'production') {
      const isLocalDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (isLocalDev) return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS policy: origin ${origin} not allowed`));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};
app.use(cors(corsOptions));

// ── Rate Limiting ─────────────────────────────────────────────────────────────
app.use('/api/', globalLimiter);

// ── Request Logging ───────────────────────────────────────────────────────────
/**
 * Morgan logs every HTTP request: method, path, status, response time.
 * 'dev' format in development: colourised, concise
 * 'combined' format in production: Apache-style, good for log aggregation
 */
app.use(
  morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
    // Skip logging health checks (Railway pings /health every 30s — noise)
    skip: (req) => req.path === '/health',
    stream: {
      write: (message) => logger.info(message.trim()),
    },
  })
);

// ── Body Parsing ──────────────────────────────────────────────────────────────
// Parse JSON bodies (application/json)
app.use(express.json({ limit: '10mb' }));

// Parse URL-encoded bodies (for any form submissions)
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Gzip JSON responses (issue 2: lists were sent uncompressed over mobile).
app.use(require('./middleware/jsonGzip').jsonGzip);

// ── Health Check ──────────────────────────────────────────────────────────────
/**
 * Root — browsers hitting the Railway domain see a helpful response (not 404).
 */
app.get('/', (req, res) => {
  res.status(200).json({
    name: 'MedCollab API',
    status: 'online',
    health: '/health',
    api: '/api',
  });
});

/**
 * Railway and Render use this endpoint to verify the service is alive.
 * Must be unauthenticated and return 200 quickly.
 * Returns DB connection state for monitoring.
 */
app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  const { isFirebaseReady } = require('./config/firebase');
  const { isCloudinaryConfigured } = require('./config/cloudinary');
  const dbState = ['disconnected', 'connected', 'connecting', 'disconnecting'];

  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV,
    // Deployed commit (Railway sets this) — confirms which build is live.
    version: (process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7) || null,
    database: dbState[mongoose.connection.readyState] || 'unknown',
    uptime: Math.floor(process.uptime()) + 's',
    firebase: isFirebaseReady(),
    cloudinary: isCloudinaryConfigured(),
    analytics: 'none',
  });
});

/**
 * Space invite deep-link landing page.
 * Opened from WhatsApp / browser — launches the app when possible.
 */
app.get('/join/:code', (req, res) => {
  const code = String(req.params.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!code || code.length < 4) {
    return res.status(400).type('html').send(
      '<!DOCTYPE html><html><body><p>Invalid invite link.</p></body></html>'
    );
  }
  const appDeepLink = `medcollab:///join/${code}`;
  const apiHint = `https://medcollab.up.railway.app/join/${code}`;
  res
    .status(200)
    .type('html')
    .send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Join Vocle space</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1.25rem;color:#0f172a}
    .code{font-size:1.75rem;letter-spacing:.2em;font-weight:700;margin:1rem 0}
    a.btn{display:inline-block;background:#0d9488;color:#fff;text-decoration:none;padding:.75rem 1.25rem;border-radius:.5rem;font-weight:600}
    p{line-height:1.5;color:#475569}
  </style>
  <script>
    // Try to open the Android app via custom scheme.
    setTimeout(function(){ window.location.href = ${JSON.stringify(appDeepLink)}; }, 80);
  </script>
</head>
<body>
  <h1>Vocle invite</h1>
  <p>You have been invited to a clinical group.</p>
  <p class="code">${code}</p>
  <p><a class="btn" href="${appDeepLink}">Open in Vocle</a></p>
  <p>If the app does not open, install Vocle, then enter this code under <strong>Spaces → Join</strong>.</p>
  <p style="font-size:.85rem;color:#94a3b8">Link: ${apiHint}</p>
</body>
</html>`);
});

// ── Local media (dev fallback when Cloudinary is not configured) ───────────────
app.use(
  '/uploads',
  express.static(path.join(process.cwd(), 'uploads'), {
    maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0,
  }),
);

// ── Platform admin portal (same Railway service as API) ────────────────────────
// Prefer monorepo ../vocle-admin locally; production uses public/admin (copied in).
const adminDirCandidates = [
  path.join(__dirname, '../../vocle-admin'),
  path.join(__dirname, '../public/admin'),
];
const adminDir = adminDirCandidates.find((dir) =>
  fs.existsSync(path.join(dir, 'index.html'))
);
if (adminDir) {
  const adminIndex = path.join(adminDir, 'index.html');
  const sendAdminIndex = (_req, res) => res.sendFile(adminIndex);
  app.get('/admin', sendAdminIndex);
  app.get('/admin/', sendAdminIndex);
  app.use(
    '/admin',
    express.static(adminDir, {
      index: false,
      redirect: false,
      maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
    })
  );
}

// ── API Routes ────────────────────────────────────────────────────────────────
/**
 * Route mounting — URL prefix maps to feature router.
 *
 * Nested routes explained:
 *
 * /api/spaces/:spaceId/channels
 *   → spaceChannelRouter (with mergeParams: true to access :spaceId)
 *   → Handles channel creation and listing within a space
 *
 * /api/spaces/:spaceId/handoffs
 *   → spaceHandoffRouter (admin/history view of handoffs in a space)
 *
 * /api/channels/:channelId/messages
 *   → messageRoutes (with mergeParams: true to access :channelId)
 *   → All message operations within a channel
 */
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/spaces', spaceRoutes);
app.use('/api/spaces/:spaceId/channels', spaceChannelRouter);
app.use('/api/handoffs', handoffRouter);
app.use('/api/spaces/:spaceId/handoffs', spaceHandoffRouter);
app.use('/api/channels', channelRouter);
app.use('/api/channels/:channelId/messages', messageRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/dev', devRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/message-requests', messageRequestRoutes);
app.use('/api/admin', adminRoutes);
// Voice bot (issue 14): propose-only; disabled unless ANTHROPIC_API_KEY is set.
app.use('/api/assistant', require('./features/assistant/assistant.routes'));
app.use('/api/calls', require('./features/calls/call.routes')); // beta 12-14

// ── API Info Route ────────────────────────────────────────────────────────────
app.get('/api', (req, res) => {
  res.json({
    name: 'MedCollab API',
    version: '1.0.0',
    status: 'Day 1 — Architecture complete. Controllers pending.',
    endpoints: {
      auth: '/api/auth',
      users: '/api/users',
      spaces: '/api/spaces',
      channels: '/api/channels',
      media: '/api/media',
      notifications: '/api/notifications',
      support: '/api/support',
      admin: '/api/admin',
    },
  });
});

// ── Error Handling ────────────────────────────────────────────────────────────
// These MUST be last — after all routes

// Catch unmatched routes (404)
app.use(notFoundHandler);

// Global error handler (catches errors passed via next(err) or thrown in asyncHandler)
app.use(errorHandler);

module.exports = app;
