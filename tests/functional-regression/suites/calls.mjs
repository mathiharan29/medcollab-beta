import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runModule } from '../src/module-runner.mjs';
import { connectSocket, waitFor } from '../src/socket.mjs';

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

async function invite(a, b, channelId, kind = 'audio') {
  const incoming = waitFor(b.socket, 'call:incoming');
  const [ack, ring] = await Promise.all([control(a.socket, 'invite', { channelId, kind }), incoming]);
  assert.equal(ack.ok, true);
  assert.equal(ack.ringMs, ringMs);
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
}];

for (const item of cases) await runModule(`calls-${item.id.slice(-2)}`, [item]);
