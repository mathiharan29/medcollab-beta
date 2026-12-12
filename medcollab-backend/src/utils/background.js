/**
 * Run a write that the request does not wait for (last-seen time, storage
 * counters, token clean-up) without risking the process.
 *
 * An un-awaited query that fails (a database blip, a failover on the shared
 * Atlas tier) is an unhandled promise rejection, and the server shuts down on
 * those. Background work must never take the API down: log and move on.
 */
const logger = require('./logger');

const background = (work, label) => {
  try {
    const p = typeof work === 'function' ? work() : work;
    const promise = p && typeof p.exec === 'function' ? p.exec() : p;
    if (promise && typeof promise.catch === 'function') {
      promise.catch((err) => logger.warn(`Background ${label} failed: ${err?.message || err}`));
    }
  } catch (err) {
    logger.warn(`Background ${label} failed: ${err?.message || err}`);
  }
};

module.exports = { background };
