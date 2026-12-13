// Beta 12-14 (item 7): voice / video call signalling, crash reports.
// Local backend only (lib.mjs refuses production). Start the server with
// CALL_RING_MS=3000 so the "no answer" case runs quickly.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { api, doctor, dmBetween, ward, BASE, sleep } from './lib.mjs';

const require = createRequire(import.meta.url);
const { io } = require('socket.io-client');

let passed = 0;
const results = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  PASS  ${name}`);
  } catch (e) {
    results.push(`  FAIL  ${name}\n        ${e.message}`);
  }
}

const connect = (who) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'], auth: { token: who.token }, forceNew: true });
    s.events = [];
    s.onAny((event, payload) => s.events.push({ event, payload }));
    s.once('authenticated', () => resolve(s));
    s.once('connect_error', reject);
    setTimeout(() => reject(new Error('socket connect timeout')), 8000);
  });
const emit = (s, event, payload) => new Promise((r) => s.emit(event, payload, r));
const waitFor = async (s, event, pred = () => true, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = s.events.find((e) => e.event === event && pred(e.payload));
    if (hit) return hit.payload;
    await sleep(50);
  }
  throw new Error(`no ${event} within ${ms} ms (got ${s.events.map((e) => e.event).join(', ')})`);
};
const lastLine = async (who, channelId) => {
  const list = (await api(who.token, 'GET', `/api/channels/${channelId}/messages?limit=5`)).data.messages;
  return list.filter((m) => m.type === 'system').map((m) => m.content.text).pop();
};

const a = await doctor('Asha Caller', { displayTitle: 'Dr' });
const b = await doctor('Bala Callee', { displayTitle: 'Dr' });
const c = await doctor('Chitra Outsider', { displayTitle: 'Dr' });
const dm = await dmBetween(a, b);
const sa = await connect(a);
const sb = await connect(b);
const sc = await connect(c);

await check('14.1 call rings the other doctor; accept, relay offer/answer/ICE, hang up → "Voice call · m:ss" line', async () => {
  const inv = await emit(sa, 'call:invite', { channelId: dm, kind: 'audio' });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const incoming = await waitFor(sb, 'call:incoming', (p) => p.callId === inv.callId);
  assert.equal(incoming.kind, 'audio');
  assert.equal(incoming.from.id, a.id);
  const acc = await emit(sb, 'call:accept', { callId: inv.callId });
  assert.equal(acc.ok, true, JSON.stringify(acc));
  await waitFor(sa, 'call:accepted', (p) => p.callId === inv.callId);
  // Callee creates the offer (see call.service flow); caller answers.
  assert.equal((await emit(sb, 'call:signal', { callId: inv.callId, data: { description: { type: 'offer', sdp: 'v=0 offer' } } })).ok, true);
  const offer = await waitFor(sa, 'call:signal', (p) => p.data?.description?.type === 'offer');
  assert.equal(offer.from, b.id);
  await emit(sa, 'call:signal', { callId: inv.callId, data: { description: { type: 'answer', sdp: 'v=0 answer' } } });
  await waitFor(sb, 'call:signal', (p) => p.data?.description?.type === 'answer');
  await emit(sa, 'call:signal', { callId: inv.callId, data: { candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } } });
  await waitFor(sb, 'call:signal', (p) => p.data?.candidate?.candidate === 'candidate:1');
  await sleep(1100);
  const end = await emit(sb, 'call:end', { callId: inv.callId });
  assert.equal(end.ok, true, JSON.stringify(end));
  const ended = await waitFor(sa, 'call:ended', (p) => p.callId === inv.callId);
  assert.equal(ended.status, 'ended');
  assert.ok(ended.durationSec >= 1);
  assert.match(await lastLine(a, dm), /^📞 Voice call · 0:0\d$/);
});

await check('14.2 an outsider can neither call into, answer nor eavesdrop on a call', async () => {
  const intoDm = await emit(sc, 'call:invite', { channelId: dm, kind: 'video' });
  assert.equal(intoDm.ok, false);
  assert.equal(intoDm.code, 'forbidden');
  const inv = await emit(sa, 'call:invite', { channelId: dm, kind: 'video' });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  assert.equal((await emit(sc, 'call:accept', { callId: inv.callId })).ok, false);
  assert.equal((await emit(sc, 'call:signal', { callId: inv.callId, data: { candidate: {} } })).ok, false);
  const r = await api(c.token, 'GET', `/api/calls/${inv.callId}`);
  assert.equal(r.status, 404);
  assert.ok(!sc.events.some((e) => e.event === 'call:incoming' && e.payload.callId === inv.callId), 'outsider was rung');
  await emit(sa, 'call:cancel', { callId: inv.callId });
});

await check('14.3 decline → caller told "declined", chat shows "Video call · declined"', async () => {
  const inv = await emit(sa, 'call:invite', { channelId: dm, kind: 'video' });
  await waitFor(sb, 'call:incoming', (p) => p.callId === inv.callId);
  const r = await api(b.token, 'POST', `/api/calls/${inv.callId}/decline`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ended = await waitFor(sa, 'call:ended', (p) => p.callId === inv.callId);
  assert.equal(ended.reason, 'declined');
  assert.equal(await lastLine(b, dm), '🎥 Video call · declined');
});

await check('14.4 caller cancels while ringing → callee stops ringing, "Missed voice call" + Alerts entry', async () => {
  const inv = await emit(sa, 'call:invite', { channelId: dm, kind: 'audio' });
  await waitFor(sb, 'call:incoming', (p) => p.callId === inv.callId);
  await emit(sa, 'call:cancel', { callId: inv.callId });
  const ended = await waitFor(sb, 'call:ended', (p) => p.callId === inv.callId);
  assert.equal(ended.status, 'missed');
  assert.equal(await lastLine(b, dm), '📞 Missed voice call');
  const alerts = (await api(b.token, 'GET', '/api/notifications?limit=5')).data.notifications;
  assert.ok(alerts.some((n) => n.type === 'missed_call' && String(n.metadata?.channelId) === dm), 'missed-call alert');
});

await check('14.5 no answer → missed after the ring time', async () => {
  const inv = await emit(sa, 'call:invite', { channelId: dm, kind: 'audio' });
  assert.equal(inv.ok, true);
  const ended = await waitFor(sa, 'call:ended', (p) => p.callId === inv.callId, inv.ringMs + 5000);
  assert.equal(ended.reason, 'no_answer');
});

await check('14.6 busy: calling someone already on a call is refused; group chats cannot be called', async () => {
  const d = await doctor('Deepa Busy', { displayTitle: 'Dr' });
  const sd = await connect(d);
  const dmAD = await dmBetween(a, d);
  const dmBD = await dmBetween(b, d);
  const first = await emit(sa, 'call:invite', { channelId: dm, kind: 'audio' });
  await emit(sb, 'call:accept', { callId: first.callId });
  const busy = await emit(sd, 'call:invite', { channelId: dmBD, kind: 'audio' });
  assert.equal(busy.ok, false);
  assert.equal(busy.code, 'busy');
  const self = await emit(sa, 'call:invite', { channelId: dmAD, kind: 'audio' });
  assert.equal(self.code, 'busy_self');
  await emit(sa, 'call:end', { callId: first.callId });
  const { general } = await ward(a, [b, c]);
  const grp = await emit(sa, 'call:invite', { channelId: general, kind: 'audio' });
  assert.equal(grp.ok, false);
  assert.equal(grp.code, 'forbidden'); // group channels have no member list → not a 1:1 chat
  sd.close();
});

await check('14.7 ICE servers are given to signed-in doctors only', async () => {
  const r = await api(a.token, 'GET', '/api/calls/ice-servers');
  assert.equal(r.status, 200);
  assert.ok(r.data.iceServers[0].urls.some((u) => u.startsWith('stun:')));
  const anon = await api(null, 'GET', '/api/calls/ice-servers');
  assert.equal(anon.status, 401);
});

await check('14.8 crash reports: stored once per day per error (counted), size-capped, signed-in only', async () => {
  const body = { message: 'RangeError: index out of range', stack: '#0 x\n'.repeat(2000), screen: '/messages', appVersion: '1.0.0+39', platform: 'android' };
  const r1 = await api(a.token, 'POST', '/api/support/crash', body);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  const r2 = await api(a.token, 'POST', '/api/support/crash', body);
  assert.equal(r2.data.id, r1.data.id);
  assert.equal(r2.data.count, r1.data.count + 1);
  assert.equal((await api(null, 'POST', '/api/support/crash', body)).status, 401);
  assert.equal((await api(a.token, 'POST', '/api/support/crash', {})).status, 400);
});

await check('14.9 a participant who loses every connection mid-call ends it (nobody stays "busy"); an offline callee keeps ringing', async () => {
  // Needs CALL_DISCONNECT_GRACE_MS (run.ps1 sets 1000).
  const grace = Number(process.env.CALL_DISCONNECT_GRACE_MS) || 20000;
  const d = await doctor('Dev Dropper', { displayTitle: 'Dr' });
  const dmD = await dmBetween(d, b);
  let sd = await connect(d);
  const inv = await emit(sd, 'call:invite', { channelId: dmD, kind: 'audio' });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  await waitFor(sb, 'call:incoming', (p) => p.callId === inv.callId);
  assert.equal((await emit(sb, 'call:accept', { callId: inv.callId })).ok, true);
  sd.close(); // phone lost signal / app killed
  const ended = await waitFor(sb, 'call:ended', (p) => p.callId === inv.callId, grace + 6000);
  assert.equal(ended.reason, 'failed');
  sd = await connect(d);
  const again = await emit(sd, 'call:invite', { channelId: dmD, kind: 'audio' });
  assert.equal(again.ok, true, `still busy: ${JSON.stringify(again)}`);
  // The callee going offline while it rings does NOT end it (push wakes them).
  sb.close();
  await sleep(grace + 1500);
  const live = await api(d.token, 'GET', `/api/calls/${again.callId}`);
  assert.equal(live.data.call.status, 'ringing', JSON.stringify(live.body));
  await emit(sd, 'call:cancel', { callId: again.callId });
  sd.close();
});

sa.close();
sb.close();
sc.close();
console.log(`\nCalls + crash reports (beta 12-14): ${passed}/${results.length}\n${results.join('\n')}`);
process.exit(passed === results.length ? 0 : 1);
