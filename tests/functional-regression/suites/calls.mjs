import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runModule } from '../src/module-runner.mjs';
import { connectSocket, waitFor } from '../src/socket.mjs';
import { backendRoot } from '../src/config.mjs';
import { backendRequire } from '../src/db.mjs';

const ringMs = 3000;
const control = (socket, event, body) => socket.timeout(5000).emitWithAck(`call:${event}`, body);
const matching = (callId) => (payload) => payload.callId === callId;
const rows = (db, collection, filter) => db((connection) =>
  connection.collection(collection).find(filter((id) => new connection.base.Types.ObjectId(id))).sort({ _id: 1 }).toArray());

async function createDm(request, a, b) {
  const consent = (await request('/api/message-requests', {
    method: 'POST', token: a.token, body: { toUserId: b.userId }, expectedStatus: 201,
  })).data.request;
  await request(`/api/message-requests/${consent.id}/accept`, { method: 'POST', token: b.token });
  return (await request('/api/channels/dm', {
    method: 'POST', token: a.token, body: { userId: b.userId },
  })).data.channel._id;
}

async function withPeers(context, labels, exercise) {
  const sockets = [];
  const connect = async (identity) => {
    const socket = await connectSocket(null, context.origin, identity.token);
    const events = [];
    socket.onAny((name, payload) => events.push({ name, payload }));
    sockets.push(socket);
    return { ...identity, socket, events };
  };
  try {
    const peers = [];
    for (const label of labels) peers.push(await connect(await context.identity(label)));
    await exercise(peers, connect);
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

function eventsFor(peer, name, callId) {
  return peer.events.filter((event) => event.name === `call:${name}` && event.payload?.callId === callId);
}

async function invite(a, b, channelId, kind = 'audio', expectedRingMs = ringMs) {
  const incoming = waitFor(b.socket, 'call:incoming');
  const [ack, ring] = await Promise.all([control(a.socket, 'invite', { channelId, kind }), incoming]);
  assert.equal(ack.ok, true);
  assert.equal(ack.ringMs, expectedRingMs);
  assert.equal(ring.ringMs, expectedRingMs);
  assert.deepEqual(
    [ring.callId, ring.channelId, ring.callerId, ring.calleeId, ring.kind, ring.status, ring.from.id],
    [ack.callId, channelId, a.userId, b.userId, kind, 'ringing', a.userId],
  );
  return ack.callId;
}

async function awaitRows(read, count) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await read();
    if (result.length >= count) return result;
    await delay(25);
  }
  const result = await read();
  assert.equal(result.length, count);
  return result;
}

const cases = [{
  id: 'FR-CALL-01', module: 'CALL', fakeClock: true,
  run: async (context) => {
    const { request, db, inbox, restartBackend } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    const start = Date.parse('2026-12-14T12:00:00.000Z');
    const clock = (step, offset) => writeFile(join(inbox, `clock-0${step}.json`),
      JSON.stringify({ iso: new Date(start + offset).toISOString() }));
    await clock(0, 0);
    await withPeers(context, ['A', 'B', 'C'], async ([a, b, peer]) => {
      const channel = await createDm(request, a, b);
      for (const [trial, hanger] of [a, b].entries()) {
        const step = trial * 3;
        const point = trial * 5000;
        await clock(step + 1, point);
        const call = await invite(a, b, channel);
        const state = async (who) => (await request(`/api/calls/${call}`, { token: who.token })).data.call;
        const readCalls = () => rows(db, 'calls', (id) => ({ _id: id(call) }));
        const ringing = await readCalls();
        assert.equal(ringing.length, 1);
        assert.deepEqual(
          [String(ringing[0]._id), String(ringing[0].callerId), String(ringing[0].calleeId), ringing[0].kind, ringing[0].status],
          [call, a.userId, b.userId, 'audio', 'ringing'],
        );
        assert.equal((await state(b)).live, true);
        await clock(step + 2, point + 1000);
        const [ack, accepted] = await Promise.all([
          control(b.socket, 'accept', { callId: call }),
          waitFor(a.socket, 'call:accepted', matching(call)),
        ]);
        assert.equal(ack.ok, true);
        assert.equal(accepted.status, 'active');
        assert.equal((await state(a)).status, 'active');
        const active = await readCalls();
        assert.equal(active[0].answeredAt.valueOf(), start + point + 1000);

        const relay = async (from, to, data) => {
          const [response, forwarded] = await Promise.all([
            control(from.socket, 'signal', { callId: call, data }),
            waitFor(to.socket, 'call:signal', matching(call)),
          ]);
          assert.equal(response.ok, true);
          assert.deepEqual(forwarded, { callId: call, from: from.userId, data });
        };
        await relay(b, a, { description: { type: 'offer', sdp: 'v=0 synthetic offer' } });
        await relay(a, b, { description: { type: 'answer', sdp: 'v=0 synthetic answer' } });
        await relay(a, b, { candidate: { candidate: 'candidate:synthetic', sdpMid: '0', sdpMLineIndex: 0 } });
        await clock(step + 3, point + 2600);
        const [end, endedA, endedB] = await Promise.all([
          control(hanger.socket, 'end', { callId: call }),
          waitFor(a.socket, 'call:ended', matching(call)),
          waitFor(b.socket, 'call:ended', matching(call)),
        ]);
        assert.equal(end.ok, true);
        assert.deepEqual(endedA, endedB);
        assert.deepEqual([endedA.status, endedA.reason, endedA.durationSec], ['ended', 'hangup', 2]);
        const logged = await readCalls();
        assert.equal(logged.length, 1);
        assert.deepEqual(
          [String(logged[0]._id), logged[0].status, logged[0].durationSec, String(logged[0].endedBy)],
          [call, 'ended', 2, hanger.userId],
        );
        const timeline = await rows(db, 'messages', (id) => ({
          channelId: id(channel), type: 'system', 'content.systemEvent': 'call_ended',
        }));
        assert.deepEqual(timeline.map((entry) => entry.content.text),
          Array(trial + 1).fill('📞 Voice call · 0:02'));
        for (const participant of [a, b]) assert.equal((await state(participant)).live, false);
        assert.equal(eventsFor(a, 'signal', call).length, 1);
        assert.equal(eventsFor(b, 'signal', call).length, 2);
        assert.equal(eventsFor(peer, 'signal', call).length, 0);
        assert.equal(eventsFor(peer, 'incoming', call).length, 0);
        assert.equal(eventsFor(a, 'ended', call).length, 1);
        assert.equal(eventsFor(b, 'ended', call).length, 1);
      }
      const allCalls = await rows(db, 'calls', (id) => ({ channelId: id(channel) }));
      assert.deepEqual(allCalls.map((call) => call.status), ['ended', 'ended']);
    });
  },
}, {
  id: 'FR-CALL-03', module: 'CALL', fakeFirebase: true,
  run: async (context) => {
    const { db, inbox, request, restartBackend } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    await withPeers(context, ['A', 'B'], async ([a, b]) => {
      const channel = await createDm(request, a, b);
      const tokens = ['synthetic-callee-phone', 'synthetic-callee-tablet'];
      await db((connection) => connection.collection('users').updateOne(
        { _id: new connection.base.Types.ObjectId(b.userId) }, { $set: { fcmTokens: tokens } },
      ));
      const outcomes = [
        ['declined', 'declined', 'video', '🎥 Video call · declined'],
        ['cancelled', 'missed', 'audio', '📞 Missed voice call'],
        ['no_answer', 'missed', 'audio', '📞 Missed voice call'],
      ];
      let missed = 0;
      for (const [index, [reason, status, kind, text]] of outcomes.entries()) {
        const call = await invite(a, b, channel, kind);
        const terminalEvents = Promise.all([
          waitFor(a.socket, 'call:ended', matching(call)),
          waitFor(b.socket, 'call:ended', matching(call)),
        ]);
        if (reason === 'declined') {
          await request(`/api/calls/${call}/decline`, { method: 'POST', token: b.token });
        } else if (reason === 'cancelled') {
          assert.equal((await control(a.socket, 'cancel', { callId: call })).ok, true);
        }
        const [endedA, endedB] = await terminalEvents;
        assert.deepEqual(endedA, endedB);
        assert.deepEqual([endedA.reason, endedA.status, endedA.durationSec], [reason, status, 0]);
        const state = (await request(`/api/calls/${call}`, { token: b.token })).data.call;
        assert.equal(state.live, false);
        assert.equal((await control(a.socket, 'end', { callId: call })).code, 'gone');
        assert.equal((await control(b.socket, 'accept', { callId: call })).code, 'gone');
        const [stored] = await rows(db, 'calls', (id) => ({ _id: id(call) }));
        assert.equal(stored.status, status);
        assert.equal(stored.answeredAt, null);
        const allLines = await awaitRows(() => rows(db, 'messages', (id) => ({
          channelId: id(channel), type: 'system', 'content.systemEvent': { $in: ['call_missed', 'call_declined'] },
        })), index + 1);
        assert.equal(allLines.length, index + 1);
        assert.equal(allLines.at(-1).content.text, text);
        const previousMissed = missed;
        if (status === 'missed') missed++;
        const allAlerts = await awaitRows(() => rows(db, 'notifications', (id) => ({
          userId: id(b.userId), type: 'missed_call',
        })), missed);
        assert.equal(allAlerts.length, missed);
        const newAlerts = allAlerts.slice(previousMissed);
        assert.equal(newAlerts.length, status === 'missed' ? 1 : 0);
        for (const alert of newAlerts) {
          assert.equal(String(alert.metadata.channelId), channel);
          assert.equal(String(alert.actorId), a.userId);
          assert.equal(alert.body, 'Missed voice call');
        }
        const capture = await readFile(join(inbox, 'fcm-capture.ndjson'), 'utf8');
        const cancellations = capture.trim().split(/\r?\n/).map((line) => JSON.parse(line).message)
          .filter(({ data }) => data.type === 'call_cancelled' && data.callId === call);
        assert.deepEqual(cancellations.map((item) => item.token).sort(), [...tokens].sort());
        assert.ok(cancellations.every((item) => item.android.ttl === 60000));
        assert.equal(eventsFor(a, 'ended', call).length, 1);
        assert.equal(eventsFor(b, 'ended', call).length, 1);
      }
    });
  },
}, {
  id: 'FR-CALL-06', module: 'CALL',
  run: async (context) => {
    const { db, restartBackend, request } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    await withPeers(context, ['A', 'B', 'B'], async ([a, b1, b2]) => {
      const channel = await createDm(request, a, b1);
      const ring2 = waitFor(b2.socket, 'call:incoming');
      const call = await invite(a, b1, channel, 'video');
      assert.equal((await ring2).callId, call);
      const [first, second] = await Promise.all([
        control(b1.socket, 'accept', { callId: call }),
        control(b2.socket, 'accept', { callId: call }),
      ]);
      const acks = [first, second];
      assert.equal(acks.filter((ack) => ack.ok && ack.callId === call).length, 1);
      assert.equal(acks.filter((ack) => !ack.ok && ack.code === 'gone').length, 1);
      await awaitRows(async () => eventsFor(a, 'accepted', call), 1);
      const active = await rows(db, 'calls', (id) => ({ channelId: id(channel) }));
      assert.equal(active.length, 1);
      assert.equal(active[0].status, 'active');
      assert.equal(String(active[0]._id), call);
      for (const peer of [b1, b2]) {
        assert.equal((await awaitRows(async () => eventsFor(peer, 'answered_elsewhere', call), 1)).length, 1);
        assert.equal(eventsFor(peer, 'incoming', call).length, 1);
      }
      assert.equal((await control(b1.socket, 'accept', { callId: call })).code, 'gone');
      assert.equal((await control(a.socket, 'end', { callId: call })).ok, true);
      assert.equal(eventsFor(a, 'accepted', call).length, 1);
    });
  },
}, {
  id: 'FR-CALL-04', module: 'CALL', fakeFirebase: true,
  run: async (context) => {
    const { db, request, inbox, restartBackend } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    await withPeers(context, ['A', 'B', 'C'], async ([a, b, c]) => {
      const direct = await createDm(request, a, b);
      await createDm(request, a, c);
      const group = (await request('/api/channels/dm/group', {
        method: 'POST', token: a.token, body: { userIds: [b.userId, c.userId] },
      })).data.channel;
      const space = await request('/api/spaces', {
        method: 'POST', token: a.token, body: { name: 'Synthetic Call Space', type: 'department' }, expectedStatus: 201,
      });
      const general = space.data.channels.find((channel) => channel.name === 'general')._id;
      const update = (collection, key, value) => db((connection) =>
        connection.collection(collection).updateOne({ _id: new connection.base.Types.ObjectId(key) }, { $set: value }));
      await update('users', b.userId, { fcmTokens: ['synthetic-refusal-token'] });
      const expectRejection = async (peer, channelId, code, kind = 'audio') => {
        const ack = await control(peer.socket, 'invite', { channelId, kind });
        assert.deepEqual([ack.ok, ack.code], [false, code]);
        assert.equal(ack.callId, undefined);
      };
      await expectRejection(a, 'malformed-chat', 'bad_request');
      await expectRejection(a, direct, 'bad_request', 'unsupported-kind');
      await expectRejection(c, direct, 'forbidden');
      await expectRejection(a, general, 'forbidden');
      await expectRejection(a, group._id, 'unsupported');
      await update('channels', direct, { isArchived: true });
      await expectRejection(a, direct, 'forbidden');
      await update('channels', direct, { isArchived: false });
      await update('users', b.userId, { isActive: false });
      await expectRejection(a, direct, 'unavailable');
      await update('users', b.userId, { isActive: true });
      await db(async (connection) => {
        const id = (value) => new connection.base.Types.ObjectId(value);
        const match = { fromUserId: id(a.userId), toUserId: id(b.userId) };
        const change = await connection.collection('messagerequests').updateOne(match, { $set: { status: 'blocked' } });
        assert.equal(change.modifiedCount, 1);
      });
      await expectRejection(a, direct, 'forbidden');
      assert.deepEqual(await rows(db, 'calls', () => ({})), []);
      for (const peer of [a, b, c]) {
        assert.deepEqual(peer.events.filter((event) => event.name === 'call:incoming'), []);
      }
      await assert.rejects(readFile(join(inbox, 'fcm-capture.ndjson')), { code: 'ENOENT' });
    });
  },
}, {
  id: 'FR-CALL-05', module: 'CALL',
  run: async (context) => {
    const { db, restartBackend, request } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    await withPeers(context, ['A', 'B', 'C'], async ([a, b, c]) => {
      const ab = await createDm(request, a, b);
      const cb = await createDm(request, c, b);
      const ac = await createDm(request, a, c);
      const first = await invite(a, b, ab);
      const busyIds = [];
      for (const [index, status] of ['ringing', 'active'].entries()) {
        if (status === 'active') assert.equal((await control(b.socket, 'accept', { callId: first })).ok, true);
        const self = await control(a.socket, 'invite', { channelId: ac, kind: 'audio' });
        assert.deepEqual([self.ok, self.code], [false, 'busy_self']);
        assert.deepEqual(await rows(db, 'calls', (id) => ({ channelId: id(ac) })), []);
        const busy = await control(c.socket, 'invite', { channelId: cb, kind: 'audio' });
        assert.deepEqual([busy.ok, busy.code], [false, 'busy']);
        const records = await rows(db, 'calls', (id) => ({ channelId: id(cb) }));
        assert.equal(records.length, index + 1);
        const missed = records.at(-1);
        assert.deepEqual([missed.status, missed.durationSec, missed.answeredAt], ['missed', 0, null]);
        const busyId = String(missed._id);
        busyIds.push(busyId);
        const lines = await rows(db, 'messages', (id) => ({
          channelId: id(cb), type: 'system', 'content.systemEvent': 'call_missed',
        }));
        assert.deepEqual(lines.map((line) => line.content.text), Array(index + 1).fill('📞 Missed voice call'));
        assert.equal(eventsFor(b, 'incoming', busyId).length, 0);
        const original = (await request(`/api/calls/${first}`, { token: b.token })).data.call;
        assert.deepEqual([original.live, original.status, original.channelId], [true, status, ab]);
      }

      assert.equal((await control(a.socket, 'end', { callId: first })).ok, true);
      const again = await invite(c, b, cb);
      assert.ok(!busyIds.includes(again));
      assert.equal((await control(c.socket, 'cancel', { callId: again })).ok, true);
    });
  },
}, {
  id: 'FR-CALL-07', module: 'CALL',
  run: async ({ request, identity, inbox, restartBackend }) => {
    const a = await identity('A');
    const path = '/api/calls/ice-servers';
    await request(path, { expectedStatus: 401 });
    const read = async () => (await request(path, { token: a.token })).data;
    const base = await read();
    assert.equal(base.turn, false);
    assert.ok(base.iceServers.some((entry) => entry.urls.some((url) => url.startsWith('stun:'))));
    assert.equal(base.iceServers.flatMap((entry) => entry.urls).some((url) => url.startsWith('turn:')), false);
    const relay = { urls: ['turn:relay.example.invalid:3478'], username: 'synthetic-client', credential: 'synthetic-time-limited' };
    const staticRelay = { urls: ['turn:static.example.invalid:3478'], username: 'synthetic-static', credential: 'synthetic-static-password' };
    const apiToken = 'synthetic-turn-provider-key';
    const provider = {
      CLOUDFLARE_TURN_KEY_ID: 'synthetic-turn-key',
      CLOUDFLARE_TURN_API_TOKEN: apiToken,
    };
    const setMode = (mode, iceServers = []) =>
      writeFile(join(inbox, 'turn-response.json'), JSON.stringify({ mode, iceServers }));
    await setMode('success', [relay]);
    await restartBackend({
      ...provider, TURN_URLS: staticRelay.urls.join(','),
      TURN_USERNAME: staticRelay.username, TURN_CREDENTIAL: staticRelay.credential,
    });
    const providerResult = await read();
    assert.deepEqual(providerResult, { iceServers: [...base.iceServers, relay], turn: true });
    await setMode('reject');
    const fallback = await read();
    assert.deepEqual(fallback, { iceServers: [...base.iceServers, staticRelay], turn: true });
    await setMode('transport-error');
    await restartBackend(provider);
    const stunOnly = await read();
    assert.deepEqual(stunOnly, base);
    assert.ok(!JSON.stringify([providerResult, fallback, stunOnly]).includes(apiToken));
    const captured = (await readFile(join(inbox, 'turn-capture.ndjson'), 'utf8'))
      .trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.deepEqual(captured, Array.from({ length: 3 }, () => ({ method: 'POST', ttl: 21600 })));
  },
}, {
  id: 'FR-CALL-08', module: 'CALL',
  run: async (context) => {
    const { db, request, restartBackend } = context;
    const grace = 1000;
    await restartBackend({ CALL_RING_MS: String(ringMs), CALL_DISCONNECT_GRACE_MS: String(grace) });
    await withPeers(context, ['A', 'A', 'B'], async ([a1, a2, b], connect) => {
      const channel = await createDm(request, a1, b);
      const active = await invite(a1, b, channel);
      assert.equal((await control(b.socket, 'accept', { callId: active })).ok, true);
      const read = async (callId) => (await request(`/api/calls/${callId}`, { token: b.token })).data.call;
      a1.socket.disconnect();
      await delay(grace + 200);
      assert.deepEqual([(await read(active)).live, (await read(active)).status], [true, 'active']);
      a2.socket.disconnect();
      const recovered = await connect(a1);
      await delay(grace + 200);
      assert.deepEqual([(await read(active)).live, (await read(active)).status], [true, 'active']);
      const failed = waitFor(b.socket, 'call:ended', matching(active));
      recovered.socket.disconnect();
      const lost = await failed;
      assert.deepEqual([lost.status, lost.reason], ['ended', 'failed']);
      assert.equal((await read(active)).live, false);

      const a = await connect(a1);
      const ringing = await invite(a, b, channel);
      const cancelled = waitFor(b.socket, 'call:ended', matching(ringing));
      a.socket.disconnect();
      const cancel = await cancelled;
      assert.deepEqual([cancel.status, cancel.reason], ['missed', 'cancelled']);
      assert.equal((await read(ringing)).live, false);

      const nextA = await connect(a1);
      const offline = await invite(nextA, b, channel);
      const noAnswer = waitFor(nextA.socket, 'call:ended', matching(offline));
      b.socket.disconnect();
      await delay(grace + 150);
      const inGrace = await read(offline);
      assert.deepEqual([inGrace.live, inGrace.status], [true, 'ringing']);
      const timedOut = await noAnswer;
      assert.deepEqual([timedOut.status, timedOut.reason], ['missed', 'no_answer']);
      assert.equal((await read(offline)).live, false);
      const nextB = await connect(b);
      const final = await invite(nextA, nextB, channel);
      assert.equal((await control(nextA.socket, 'cancel', { callId: final })).ok, true);
      assert.equal((await read(final)).live, false);
      const allCalls = await rows(db, 'calls', (id) => ({ channelId: id(channel) }));
      assert.deepEqual(allCalls.map((item) => item.status), ['ended', 'missed', 'missed', 'missed']);
    });
  },
}, {
  id: 'FR-CALL-09', module: 'CALL',
  run: async (context) => {
    const { db, request, restartBackend, origin } = context;
    await restartBackend({ CALL_RING_MS: String(ringMs) });
    await withPeers(context, ['A', 'B', 'C'], async ([a, b, unrelated]) => {
      const channel = await createDm(request, a, b);
      const callId = await invite(a, b, channel, 'video');
      const path = `/api/calls/${callId}`;
      const read = async (who) => (await request(path, { token: who.token })).data.call;
      assert.deepEqual(await read(a), await read(b));
      assert.deepEqual([(await read(b)).status, (await read(b)).live], ['ringing', true]);
      await request('/api/calls/not-a-call-id', { token: a.token, expectedStatus: 400 });
      await request(path, { token: unrelated.token, expectedStatus: 404 });
      await request(path, { expectedStatus: 401 });
      const require = backendRequire(backendRoot);
      const expired = require('jsonwebtoken').sign({ userId: a.userId },
        'synthetic-access-secret-00000000000000000000000000000001', { expiresIn: -1 });
      await request(path, { token: expired, expectedStatus: 401 });
      const rejected = require('socket.io-client').io(origin, {
        auth: { token: expired }, autoConnect: false, reconnection: false, transports: ['websocket'],
      });
      try {
        const failure = waitFor(rejected, 'connect_error');
        rejected.connect();
        assert.match((await failure).message, /authentication failed/i);
        assert.equal(rejected.connected, false);
      } finally {
        rejected.disconnect();
      }

      const wrongRole = await control(a.socket, 'accept', { callId });
      assert.deepEqual([wrongRole.ok, wrongRole.code], [false, 'forbidden']);
      const other = await control(unrelated.socket, 'accept', { callId });
      assert.deepEqual([other.ok, other.code], [false, 'forbidden']);
      await request(`${path}/decline`, { method: 'POST', token: unrelated.token, expectedStatus: 403 });
      const signalAt = (size) => {
        const data = { description: { type: 'offer', sdp: '' } };
        data.description.sdp = 's'.repeat(size - Buffer.byteLength(JSON.stringify(data)));
        assert.equal(Buffer.byteLength(JSON.stringify(data)), size);
        return data;
      };
      const limit = 65536;
      const valid = signalAt(limit);
      const [ack, seen] = await Promise.all([
        control(a.socket, 'signal', { callId, data: valid }),
        waitFor(b.socket, 'call:signal', matching(callId)),
      ]);
      assert.equal(ack.ok, true);
      assert.deepEqual(seen, { callId, from: a.userId, data: valid });
      const oversized = await control(a.socket, 'signal', { callId, data: signalAt(limit + 1) });
      assert.deepEqual([oversized.ok, oversized.code], [false, 'bad_request']);
      const [declined, ended] = await Promise.all([
        request(`${path}/decline`, { method: 'POST', token: b.token }),
        waitFor(a.socket, 'call:ended', matching(callId)),
      ]);
      assert.equal(declined.data.call.status, 'declined');
      assert.equal(ended.reason, 'declined');
      assert.equal((await read(a)).live, false);
      assert.equal((await read(b)).live, false);
      assert.equal(eventsFor(b, 'signal', callId).length, 1);
      assert.equal(eventsFor(unrelated, 'signal', callId).length, 0);
      assert.equal(eventsFor(a, 'ended', callId).length, 1);
      assert.equal((await rows(db, 'calls', (id) => ({ channelId: id(channel) }))).length, 1);
    });
  },
}, {
  id: 'FR-CALL-22', module: 'CALL', fakeFirebase: true, fakeClock: true,
  run: async (context) => {
    const { db, inbox } = context;
    const now = '2026-12-14T12:00:00.000Z';
    await writeFile(join(inbox, 'clock-01.json'), JSON.stringify({ iso: now }));
    await withPeers(context, ['A', 'B'], async ([a, b]) => {
      const channel = await createDm(context.request, a, b);
      const tokens = ['synthetic-call-phone', 'synthetic-call-tablet'];
      const setTokens = (fcmTokens) => db((connection) => connection.collection('users')
        .updateOne({ _id: new connection.base.Types.ObjectId(b.userId) }, { $set: { fcmTokens } }));
      await setTokens(tokens);
      const modes = { [tokens[1]]: 'temporary' };
      await writeFile(join(inbox, 'fcm-modes.json'), JSON.stringify(modes));
      const defaultRingMs = 45000;
      const callId = await invite(a, b, channel, 'video', defaultRingMs);
      const capture = async () => (await readFile(join(inbox, 'fcm-capture.ndjson'), 'utf8'))
        .trim().split(/\r?\n/).map((line) => JSON.parse(line));
      const callsByType = async (id, type) => (await capture()).filter(({ message }) =>
        message.data.callId === id && message.data.type === type);
      const incoming = await callsByType(callId, 'call_incoming');
      assert.deepEqual(incoming.map(({ message }) => message.token).sort(), [...tokens].sort());
      for (const { mode, message } of incoming) {
        assert.equal(mode, modes[message.token] ?? 'success');
        assert.deepEqual(message.android, { priority: 'high', ttl: defaultRingMs });
        assert.deepEqual(Object.keys(message.data).sort(), [
          'type', 'callId', 'channelId', 'kind', 'callerId', 'callerName', 'callerAvatarUrl', 'title', 'body', 'expiresAt',
        ].sort());
        assert.deepEqual(
          [message.data.callerId, message.data.callerName, message.data.channelId, message.data.kind, message.data.expiresAt],
          [a.userId, 'Dr Synthetic A', channel, 'video', String(Date.parse(now) + defaultRingMs)],
        );
        assert.equal(message.apns.headers['apns-expiration'], String((Date.parse(now) + defaultRingMs) / 1000));
      }
      const [accepted, event] = await Promise.all([
        control(b.socket, 'accept', { callId }),
        waitFor(a.socket, 'call:accepted', matching(callId)),
      ]);
      assert.equal(accepted.ok, true);
      assert.equal(event.status, 'active');
      const cancels = await callsByType(callId, 'call_cancelled');
      assert.deepEqual(cancels.map(({ message }) => message.token).sort(), [...tokens].sort());
      assert.ok(cancels.every(({ message }) => message.android.ttl === 60000));
      assert.equal((await control(b.socket, 'end', { callId })).ok, true);

      await setTokens([]);
      const noToken = await invite(a, b, channel, 'audio', defaultRingMs);
      assert.equal((await control(b.socket, 'accept', { callId: noToken })).ok, true);
      assert.equal((await control(a.socket, 'end', { callId: noToken })).ok, true);
      assert.equal((await capture()).filter(({ message }) => message.data.callId === noToken).length, 0);
      assert.equal(eventsFor(b, 'incoming', noToken).length, 1);
      assert.equal(eventsFor(a, 'accepted', noToken).length, 1);
    });
  },
}];

for (const item of cases) await runModule(`calls-${item.id.slice(-2)}`, [item]);
