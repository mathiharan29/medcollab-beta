/**
 * SERVER.JS — Entry Point
 *
 * This file:
 * 1. Loads environment variables (.env)
 * 2. Connects to MongoDB
 * 3. Initialises third-party services (Cloudinary, Firebase)
 * 4. Creates the HTTP server from the Express app
 * 5. Attaches Socket.io to the HTTP server
 * 6. Starts listening on the configured port
 * 7. Handles graceful shutdown (SIGTERM, SIGINT)
 *
 * Why Node's http.createServer instead of app.listen()?
 * Socket.io needs to attach to the underlying HTTP server, not Express.
 * app.listen() creates an HTTP server internally but doesn't expose it.
 * http.createServer(app) gives us the server reference for Socket.io.
 *
 * Graceful shutdown:
 * Railway sends SIGTERM before killing a container (e.g. during deploys).
 * We catch SIGTERM, stop accepting new connections, finish in-flight requests,
 * and close the DB connection cleanly. This prevents data corruption.
 */

// Load .env file FIRST — before any other imports that read process.env
require('dotenv').config();

const http = require('http');
const app = require('./app');
const connectDB = require('./config/database');
const { connectCloudinary, isCloudinaryConfigured } = require('./config/cloudinary');
const { connectFirebase } = require('./config/firebase');
const { initSocket } = require('./socket');
const logger = require('./utils/logger');

// ── Server Configuration ──────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT) || 5000;
const NODE_ENV = process.env.NODE_ENV || 'development';

// ── Validate Required Environment Variables ───────────────────────────────────
const REQUIRED_ENV = ['JWT_SECRET', 'JWT_REFRESH_SECRET'];
if (NODE_ENV === 'production') {
  REQUIRED_ENV.push('MONGODB_URI');
}

const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key]);
if (missingEnv.length > 0) {
  logger.error(`Missing required environment variables: ${missingEnv.join(', ')}`);
  logger.error('Copy .env.example to .env and fill in the values');
  process.exit(1);
}

if (NODE_ENV === 'production') {
  if (process.env.OTP_BYPASS === 'true') {
    logger.error('OTP_BYPASS must not be enabled in production');
    process.exit(1);
  }

  if (!isCloudinaryConfigured()) {
    logger.warn(
      'PRODUCTION WARNING: Cloudinary is not configured. ' +
      'Local disk uploads/ are ephemeral on Railway and will be lost on redeploy.',
    );
  }

  if (!process.env.API_BASE_URL && !isCloudinaryConfigured()) {
    logger.warn(
      'PRODUCTION WARNING: Set API_BASE_URL to your public HTTPS Railway URL ' +
      'if using local media fallback.',
    );
  }

  if (!process.env.MSG91_AUTH_KEY) {
    logger.warn('PRODUCTION WARNING: MSG91_AUTH_KEY missing — OTP will fail');
  } else if (!process.env.MSG91_TEMPLATE_ID) {
    logger.warn(
      'MSG91_TEMPLATE_ID not set — server OTP SMS disabled; use MSG91 widget on client',
    );
  }
}

// ── Bootstrap Function ────────────────────────────────────────────────────────
const startServer = async () => {
  try {
    // 1. Connect to MongoDB Atlas
    await connectDB();

    // REQ 5: give every onboarded doctor a Vocle ID (@username). Idempotent;
    // runs in the background so startup is not delayed. Not in NODE_ENV=test:
    // the security suite starts extra servers mid-run and checks that
    // unrelated requests leave the database unchanged.
    if (process.env.NODE_ENV !== 'test') {
      require('./utils/username')
        .backfillUsernames()
        .catch((err) => logger.error(`Username backfill failed: ${err.message}`));
    }

    // 2. Initialise Cloudinary (media storage)
    connectCloudinary();

    // 3. Initialise Firebase Admin (push notifications)
    connectFirebase();

    // 4. Create HTTP server from Express app
    const httpServer = http.createServer(app);

    // 5. Attach Socket.io to the HTTP server
    initSocket(httpServer);

    // 6. Listen on all interfaces (required for Railway/Docker public routing)
    const host = '0.0.0.0';
    httpServer.listen(PORT, host, () => {
      logger.info(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
      logger.info(`  MedCollab API — ${NODE_ENV.toUpperCase()}`);
      logger.info(`  Listening on port ${PORT} (${host})`);
      logger.info(`  Health: /health`);
      logger.info(`  API:    /api`);
      logger.info(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    });

    // ── Graceful Shutdown ────────────────────────────────────────────────────
    /**
     * Handle shutdown signals gracefully.
     *
     * SIGTERM: Railway/Render sends this before stopping the container
     * SIGINT:  Ctrl+C in terminal (development)
     *
     * Graceful shutdown sequence:
     * 1. Stop HTTP server accepting new connections
     * 2. Wait for in-flight requests to complete (30s timeout)
     * 3. Close MongoDB connection
     * 4. Exit process
     */
    // exitCode: 0 for a requested stop (SIGTERM/SIGINT); 1 for a fault, so
    // Railway's ON_FAILURE restart policy brings the service back up. Exiting
    // 0 after a fault left the API down with nothing to restart it.
    const gracefulShutdown = async (signal, exitCode = 0) => {
      logger.info(`${signal} received — starting graceful shutdown`);

      // Stop accepting new HTTP connections
      httpServer.close(async () => {
        logger.info('HTTP server closed');

        try {
          const mongoose = require('mongoose');
          await mongoose.connection.close();
          await connectDB.stopMemoryServer?.();
          logger.info('MongoDB connection closed');
          process.exit(exitCode);
        } catch (err) {
          logger.error('Error during shutdown:', err.message);
          process.exit(1);
        }
      });

      // Force kill if graceful shutdown takes too long (30 seconds)
      setTimeout(() => {
        logger.error('Graceful shutdown timed out — forcing exit');
        process.exit(1);
      }, 30000);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    // ── Unhandled Promise Rejections ──────────────────────────────────────────
    // Catch any unhandled promise rejections (shouldn't happen with asyncHandler
    // but acts as a safety net)
    process.on('unhandledRejection', (reason, promise) => {
      logger.error('Unhandled Promise Rejection:', reason);
      // In production, crash and let Railway restart the service
      // (better than running in an unknown state)
      if (NODE_ENV === 'production') {
        gracefulShutdown('unhandledRejection', 1);
      }
    });

    process.on('uncaughtException', (err) => {
      logger.error('Uncaught Exception:', err.message);
      // Always crash on uncaught exceptions — state is unknown
      process.exit(1);
    });

  } catch (err) {
    logger.error(`Failed to start server: ${err.message}`);
    process.exit(1);
  }
};

// ── Start ─────────────────────────────────────────────────────────────────────
startServer();
