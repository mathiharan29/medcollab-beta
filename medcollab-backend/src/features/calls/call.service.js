/**
 * Call signalling (beta 12-14, item 7) — WhatsApp-style 1:1 voice and video
 * calls inside a direct chat.
 *
 * Flow:
 *   caller  call:invite {channelId, kind}  → server checks the chat, rings
 *           the other doctor (socket `call:incoming` + high-priority push)
 *   callee  call:accept {callId}           → caller gets `call:accepted`
 *   both    call:signal {callId, data}     → relayed to the other side only
 *           (WebRTC offer / answer / ICE candidates)
 *   either  call:end / call:decline / call:cancel → `call:ended {reason}`
 *   no answer in RING_MS                   → missed (+ "Missed call" alert)
 *
 * Audio and video go phone-to-phone; nothing is recorded. Each call leaves
 * one line in the chat ("Voice call · 2:31", "Missed video call").
 *
 * State of live calls is kept in memory (one server instance on Railway);
 * the Call document is the durable record.
 */
const Channel = require('../channels/channel.model');
const User = require('../users/user.model');
const { Call, CALL_STATUS } = require('./call.model');
const { CHANNEL_TYPES, NOTIFICATION_TYPES, MESSAGE_PRIORITY } = require('../../constants');
const { isBlockedPair } = require('../../utils/knownUsers');
const logger = require('../../utils/logger');

const RING_MS = Number(process.env.CALL_RING_MS || 45000);

/** callId → { call (plain), timer } for ringing / active calls */
const live = new Map();
let ioRef = null;
const setIO = (io) => {
  ioRef = io;
};

class CallError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const sid = (v) => (v == null ? '' : String(v._id || v));
const toUser = (userId, event, payload) => {
  try {
    if (ioRef) ioRef.to(`user:${sid(userId)}`).emit(event, payload);
  } catch (err) {
    logger.debug(`call emit skipped: ${err.message}`);
  }
};

const isBusy = (userId) => {
  const id = sid(userId);
  for (const { call } of live.values()) {
    if (sid(call.callerId) === id || sid(call.calleeId) === id) return true;
  }
  return false;
};

const publicCall = (call, extra = {}) => ({
  callId: sid(call._id),
  channelId: sid(call.channelId),
  callerId: sid(call.callerId),
  calleeId: sid(call.calleeId),
  kind: call.kind,
  status: call.status,
  answeredAt: call.answeredAt || null,
  ...extra,
});

/** "2:31" / "1:02:05" */
const formatDuration = (sec) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

/** One line in the chat for the finished call. Never throws. */
const logCall = async (call, caller) => {
  try {
    const { postSystemMessage } = require('../../utils/systemMessages');
    const label = call.kind === 'video' ? 'video call' : 'voice call';
    const icon = call.kind === 'video' ? '🎥' : '📞';
    let text;
    if (call.status === CALL_STATUS.ENDED && call.answeredAt) {
      text = `${icon} ${label[0].toUpperCase()}${label.slice(1)} · ${formatDuration(call.durationSec)}`;
    } else if (call.status === CALL_STATUS.DECLINED) {
      text = `${icon} ${label[0].toUpperCase()}${label.slice(1)} · declined`;
    } else {
      text = `${icon} Missed ${label}`;
    }
    await postSystemMessage({
      channel: { _id: call.channelId, spaceId: null },
      actor: caller,
      event: `call_${call.status}`,
      text,
      notifyUserIds: [sid(call.callerId), sid(call.calleeId)],
    });
  } catch (err) {
    logger.warn(`Call log line failed: ${err.message}`);
  }
};

/** Data-only push that rings (or stops ringing) the callee's phone. */
const pushToUser = async (userId, data, { ttlMs = RING_MS, alert = null } = {}) => {
  try {
    const recipient = await User.findById(userId).select('fcmTokens').lean();
    const tokens = recipient?.fcmTokens || [];
    if (!tokens.length) return;
    const { getFirebaseMessaging } = require('../../config/firebase');
    const messaging = getFirebaseMessaging();
    const stringData = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
    await Promise.allSettled(
      tokens.map((token) =>
        messaging.send({
          token,
          data: stringData,
          android: { priority: 'high', ttl: ttlMs },
          ...(alert
            ? {
                apns: {
                  payload: { aps: { alert, sound: 'default', 'thread-id': stringData.channelId || 'vocle-call' } },
                  headers: { 'apns-priority': '10', 'apns-expiration': String(Math.floor((Date.now() + ttlMs) / 1000)) },
                },
              }
            : {}),
        })
      )
    );
  } catch (err) {
    logger.debug(`Call push skipped: ${err.message}`);
  }
};

const finish = async (callId, status, { by = null, reason = status } = {}) => {
  const entry = live.get(callId);
  if (!entry) return null;
  live.delete(callId);
  clearTimeout(entry.timer);
  const { call } = entry;
  const endedAt = new Date();
  const durationSec = call.answeredAt ? Math.round((endedAt - new Date(call.answeredAt)) / 1000) : 0;
  const finalStatus = status;
  const doc = await Call.findByIdAndUpdate(
    callId,
    { status: finalStatus, endedAt, endedBy: by, durationSec },
    { returnDocument: 'after' }
  ).lean();
  const done = doc || { ...call, status: finalStatus, endedAt, durationSec };
  const payload = publicCall(done, { reason, durationSec });
  toUser(call.callerId, 'call:ended', payload);
  toUser(call.calleeId, 'call:ended', payload);
  if (!call.answeredAt) {
    // Stop the ringing notification on the callee's phone(s).
    await pushToUser(call.calleeId, { type: 'call_cancelled', callId, channelId: sid(call.channelId) }, { ttlMs: 60000 });
  }
  const caller = await User.findById(call.callerId).select('name displayTitle avatarUrl').lean();
  await logCall(done, caller);
  if (finalStatus === CALL_STATUS.MISSED) {
    const { sendNotification } = require('../../services/notification.service');
    const label = call.kind === 'video' ? 'video call' : 'voice call';
    await sendNotification({
      userId: call.calleeId,
      type: NOTIFICATION_TYPES.MISSED_CALL,
      title: caller?.name || 'Missed call',
      body: `Missed ${label}`,
      referenceId: call.channelId,
      referenceType: 'Channel',
      metadata: { channelId: call.channelId, callId },
      actor: caller ? { ...caller, _id: call.callerId } : null,
      priority: MESSAGE_PRIORITY.URGENT,
    });
  }
  return payload;
};

/** Caller starts a call in a 1:1 direct chat. */
const startCall = async ({ caller, channelId, kind }) => {
  if (!['audio', 'video'].includes(kind)) throw new CallError('bad_request', 'kind must be audio or video');
  if (!/^[a-f0-9]{24}$/i.test(String(channelId || ''))) throw new CallError('bad_request', 'Invalid chat');
  const channel = await Channel.findById(channelId).select('type spaceId members isArchived').lean();
  const callerId = sid(caller._id);
  const members = (channel?.members || []).map(sid);
  if (!channel || channel.isArchived || !members.includes(callerId)) {
    throw new CallError('forbidden', 'You are not in this chat');
  }
  // 1:1 chats only (no group / Needl calls yet, no calling yourself).
  if (channel.type !== CHANNEL_TYPES.DIRECT || channel.spaceId || members.length !== 2) {
    throw new CallError('unsupported', 'Calls are available in one-to-one chats');
  }
  const calleeId = members.find((m) => m !== callerId);
  const callee = await User.findById(calleeId).select('name isActive').lean();
  if (!callee || callee.isActive === false) throw new CallError('unavailable', 'This doctor is not available');
  if (await isBlockedPair(callerId, calleeId)) throw new CallError('forbidden', 'You cannot call this doctor');
  if (isBusy(callerId)) throw new CallError('busy_self', 'You are already in a call');

  const call = await Call.create({ channelId, callerId, calleeId, kind });
  const plain = call.toObject();
  if (isBusy(calleeId)) {
    // Ring nobody; the caller hears "busy" and the chat shows a missed call.
    live.set(sid(call._id), { call: plain, timer: null });
    await finish(sid(call._id), CALL_STATUS.MISSED, { reason: 'busy' });
    throw new CallError('busy', `${callee.name || 'They are'} on another call`);
  }
  const callId = sid(call._id);
  const timer = setTimeout(() => {
    finish(callId, CALL_STATUS.MISSED, { reason: 'no_answer' }).catch((err) =>
      logger.warn(`Call timeout failed: ${err.message}`)
    );
  }, RING_MS);
  if (typeof timer.unref === 'function') timer.unref();
  live.set(callId, { call: plain, timer });

  const from = { id: callerId, name: caller.name || 'Doctor', avatarUrl: caller.avatarUrl || null };
  const incoming = publicCall(plain, { from, ringMs: RING_MS });
  toUser(calleeId, 'call:incoming', incoming);
  const label = kind === 'video' ? 'Incoming video call' : 'Incoming voice call';
  await pushToUser(
    calleeId,
    {
      type: 'call_incoming',
      callId,
      channelId: sid(channelId),
      kind,
      callerId,
      callerName: from.name,
      callerAvatarUrl: from.avatarUrl || '',
      title: from.name,
      body: label,
      expiresAt: Date.now() + RING_MS,
    },
    { alert: { title: from.name, body: label } }
  );
  return incoming;
};

const requireLive = (callId, userId) => {
  const entry = live.get(String(callId || ''));
  if (!entry) throw new CallError('gone', 'This call has ended');
  const id = sid(userId);
  const { call } = entry;
  if (id !== sid(call.callerId) && id !== sid(call.calleeId)) throw new CallError('forbidden', 'Not your call');
  return entry;
};

const acceptCall = async ({ user, callId }) => {
  const entry = requireLive(callId, user._id);
  const { call } = entry;
  if (sid(user._id) !== sid(call.calleeId)) throw new CallError('forbidden', 'Only the person called can answer');
  if (call.status !== CALL_STATUS.RINGING) throw new CallError('gone', 'Already answered');
  clearTimeout(entry.timer);
  call.status = CALL_STATUS.ACTIVE;
  call.answeredAt = new Date();
  entry.timer = null;
  await Call.updateOne({ _id: callId }, { status: CALL_STATUS.ACTIVE, answeredAt: call.answeredAt });
  const payload = publicCall(call);
  toUser(call.callerId, 'call:accepted', payload);
  // The callee's other phones stop ringing.
  toUser(call.calleeId, 'call:answered_elsewhere', payload);
  await pushToUser(call.calleeId, { type: 'call_cancelled', callId: sid(callId), channelId: sid(call.channelId) }, { ttlMs: 60000 });
  return payload;
};

const declineCall = async ({ user, callId }) => {
  const { call } = requireLive(callId, user._id);
  if (sid(user._id) !== sid(call.calleeId) || call.status !== CALL_STATUS.RINGING) {
    throw new CallError('forbidden', 'Only a ringing call can be declined');
  }
  return finish(sid(callId), CALL_STATUS.DECLINED, { by: user._id, reason: 'declined' });
};

/** Hang up: before an answer the caller cancels (missed); after, it ends. */
const endCall = async ({ user, callId, reason = 'hangup' }) => {
  const { call } = requireLive(callId, user._id);
  if (call.status === CALL_STATUS.RINGING) {
    if (sid(user._id) === sid(call.calleeId)) {
      return finish(sid(callId), CALL_STATUS.DECLINED, { by: user._id, reason: 'declined' });
    }
    return finish(sid(callId), CALL_STATUS.MISSED, { by: user._id, reason: 'cancelled' });
  }
  const failed = reason === 'failed';
  return finish(sid(callId), failed && !call.answeredAt ? CALL_STATUS.FAILED : CALL_STATUS.ENDED, {
    by: user._id,
    reason,
  });
};

/** WebRTC offer / answer / ICE candidate → the other participant only. */
const relaySignal = ({ user, callId, data }) => {
  const { call } = requireLive(callId, user._id);
  if (!data || typeof data !== 'object') throw new CallError('bad_request', 'Missing signal');
  const size = JSON.stringify(data).length;
  if (size > 64 * 1024) throw new CallError('bad_request', 'Signal too large');
  const from = sid(user._id);
  const to = from === sid(call.callerId) ? call.calleeId : call.callerId;
  toUser(to, 'call:signal', { callId: sid(callId), from, data });
};

/** Current state of a call for one of its two participants (app opened from the ringing notification). */
const getCall = async ({ user, callId }) => {
  if (!/^[a-f0-9]{24}$/i.test(String(callId || ''))) throw new CallError('bad_request', 'Invalid call');
  const entry = live.get(String(callId));
  const call = entry?.call || (await Call.findById(callId).lean());
  const id = sid(user._id);
  if (!call || (id !== sid(call.callerId) && id !== sid(call.calleeId))) throw new CallError('not_found', 'Call not found');
  const caller = await User.findById(call.callerId).select('name avatarUrl').lean();
  return publicCall(call, {
    live: Boolean(entry),
    from: { id: sid(call.callerId), name: caller?.name || 'Doctor', avatarUrl: caller?.avatarUrl || null },
  });
};

/**
 * STUN/TURN servers for the phones. TURN relays the call when both phones
 * are behind mobile-carrier NAT (common in India) — without it some calls
 * connect but carry no audio. Configure one of:
 *   TURN_URLS (comma list) + TURN_USERNAME + TURN_CREDENTIAL, or
 *   CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN (short-lived creds).
 */
const iceServers = async () => {
  const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const token = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (keyId && token) {
    try {
      const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 6 * 60 * 60 }),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const body = await res.json();
        const list = Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : [];
        return { iceServers: [...servers, ...list], turn: list.length > 0 };
      }
      logger.warn(`Cloudflare TURN credentials failed: ${res.status}`);
    } catch (err) {
      logger.warn(`Cloudflare TURN credentials failed: ${err.message}`);
    }
  }
  const urls = (process.env.TURN_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (urls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    servers.push({ urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
    return { iceServers: servers, turn: true };
  }
  return { iceServers: servers, turn: false };
};

/** For tests: forget live calls. */
const _reset = () => {
  for (const { timer } of live.values()) clearTimeout(timer);
  live.clear();
};

/**
 * A participant has had no connection for the grace period (phone lost
 * signal, app killed mid-call). Without this the call stayed "live" and both
 * doctors were "busy" until the server restarted (device check 12-14).
 * A callee who is offline while it RINGS is left alone — the push wakes
 * their phone; the ring timeout still ends it.
 */
const onUserOffline = async (userId) => {
  const id = sid(userId);
  for (const [callId, { call }] of live.entries()) {
    const isCaller = sid(call.callerId) === id;
    const isCallee = sid(call.calleeId) === id;
    if (!isCaller && !isCallee) continue;
    if (call.status === CALL_STATUS.RINGING) {
      if (isCaller) await finish(callId, CALL_STATUS.MISSED, { by: call.callerId, reason: 'cancelled' });
    } else {
      await finish(callId, CALL_STATUS.ENDED, { by: id, reason: 'failed' });
    }
  }
};

module.exports = {
  onUserOffline,
  CallError,
  setIO,
  startCall,
  acceptCall,
  declineCall,
  endCall,
  relaySignal,
  getCall,
  iceServers,
  formatDuration,
  isBusy,
  RING_MS,
  _reset,
};
