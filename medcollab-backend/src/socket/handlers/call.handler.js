/**
 * Call signalling over the doctor's authenticated socket (beta 12-14, item 7).
 * See features/calls/call.service.js for the flow. Every event acknowledges
 * with { ok, ... } or { ok: false, code, message }.
 */
const calls = require('../../features/calls/call.service');
const User = require('../../features/users/user.model');
const logger = require('../../utils/logger');

const registerCallHandlers = (io, socket) => {
  calls.setIO(io);

  const user = async () => {
    // Live account state for every call action (never a cached profile —
    // a deactivated doctor must not start or answer calls; VOCLE-811).
    const u = await User.findById(socket.userId).select('name avatarUrl isActive').lean();
    if (!u || u.isActive === false) throw new calls.CallError('forbidden', 'Account unavailable');
    return u;
  };

  const handle = (event, fn) => {
    socket.on(event, async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const result = await fn(payload || {});
        reply({ ok: true, ...(result || {}) });
      } catch (err) {
        if (!(err instanceof calls.CallError)) logger.warn(`${event} failed: ${err.message}`);
        reply({ ok: false, code: err.code || 'error', message: err instanceof calls.CallError ? err.message : 'Call failed' });
      }
    });
  };

  handle('call:invite', async ({ channelId, kind }) =>
    calls.startCall({ caller: await user(), channelId, kind }));
  handle('call:accept', async ({ callId }) => calls.acceptCall({ user: await user(), callId }));
  handle('call:decline', async ({ callId }) => calls.declineCall({ user: await user(), callId }));
  handle('call:cancel', async ({ callId }) => calls.endCall({ user: await user(), callId, reason: 'cancelled' }));
  handle('call:end', async ({ callId, reason }) =>
    calls.endCall({ user: await user(), callId, reason: reason === 'failed' ? 'failed' : 'hangup' }));
  handle('call:signal', async ({ callId, data }) => {
    calls.relaySignal({ user: { _id: socket.userId }, callId, data });
    return {};
  });
};

module.exports = { registerCallHandlers };
