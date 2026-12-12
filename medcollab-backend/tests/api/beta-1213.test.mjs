// Beta round 12-13 (server): voice "Played", request note, Needl and
// community photos, pinned chats, @mentions in threads, support tickets.
// Local backend only (lib.mjs refuses production).
import assert from 'node:assert/strict';
import { api, doctor, ward, dmBetween } from './lib.mjs';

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

const AUDIO = 'https://res.cloudinary.com/demo/video/upload/v1/medcollab/messages/u/note.m4a';
const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/medcollab/avatars/u/group.jpg';

const a = await doctor('Asha Played', { displayTitle: 'Dr', institution: 'KEM Mumbai' });
const b = await doctor('Bala Played', { displayTitle: 'Dr' });
const c = await doctor('Chitra Played', { displayTitle: 'Dr' });
const outsider = await doctor('Outsider Played', { displayTitle: 'Dr' });
const dm = await dmBetween(a, b);

const sendAudio = async (who, channel) => (await api(who.token, 'POST', `/api/channels/${channel}/messages`, {
  type: 'audio', content: { mediaUrl: AUDIO, durationMs: 4200 },
})).data.message;

// ── Played receipts ────────────────────────────────────────────────────
await check('13.1 receiver plays a voice message: sender sees playedBy (and DM read)', async () => {
  const m = await sendAudio(a, dm);
  const r = await api(b.token, 'POST', `/api/channels/${dm}/messages/${m._id}/played`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.playedBy.length, 1);
  assert.equal(String(r.data.playedBy[0].userId), b.id);
  const list = (await api(a.token, 'GET', `/api/channels/${dm}/messages`)).data.messages;
  const mine = list.find((x) => x._id === m._id);
  assert.equal(mine.playedBy.length, 1);
  assert.ok(mine.readBy.some((x) => String(x.userId?._id || x.userId) === b.id), 'played implies seen');
});

await check('13.2 played is idempotent; the sender and outsiders are not recorded', async () => {
  const m = await sendAudio(a, dm);
  await api(b.token, 'POST', `/api/channels/${dm}/messages/${m._id}/played`);
  const again = await api(b.token, 'POST', `/api/channels/${dm}/messages/${m._id}/played`);
  assert.equal(again.data.playedBy.length, 1);
  const own = await api(a.token, 'POST', `/api/channels/${dm}/messages/${m._id}/played`);
  assert.equal(own.status, 200);
  assert.equal(own.data.playedBy.length, 1, 'own play not recorded');
  const foreign = await api(outsider.token, 'POST', `/api/channels/${dm}/messages/${m._id}/played`);
  assert.equal(foreign.status, 403);
});

await check('13.3 only voice messages can be marked played', async () => {
  const t = (await api(a.token, 'POST', `/api/channels/${dm}/messages`, { type: 'text', content: { text: 'hi' } })).data.message;
  const r = await api(b.token, 'POST', `/api/channels/${dm}/messages/${t._id}/played`);
  assert.equal(r.status, 400);
});

// ── Message request note ───────────────────────────────────────────────
await check('16.1 a request without a note gets a friendly "Hi …" note', async () => {
  const r = await api(a.token, 'POST', '/api/message-requests', { toUserId: c.id });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const note = r.data.request.introMessage;
  assert.match(note, /^Hi, I'm Dr Asha Played from KEM Mumbai\. I'd like to connect on Vocle\.$/);
});

await check('16.2 a note the doctor wrote is kept as written', async () => {
  const r = await api(b.token, 'POST', '/api/message-requests', { toUserId: c.id, introMessage: 'Hi Chitra, ICU consult please' });
  assert.equal(r.data.request.introMessage, 'Hi Chitra, ICU consult please');
});

// ── Needl photo ────────────────────────────────────────────────────────
// Needl members must already be connected (accepted request / shared group).
await ward(a, [b, c], 'Needl Ward');
const expanded = await api(a.token, 'POST', `/api/channels/${dm}/expand`, { userIds: [c.id], history: 'none' });
if (!expanded.data?.channel) throw new Error(`expand failed: ${expanded.status} ${JSON.stringify(expanded.body)}`);
const needl = expanded.data.channel._id;

await check('12.1 a Needl member sets the group photo; it is the Needl\'s, not a member\'s', async () => {
  const r = await api(c.token, 'PUT', `/api/channels/${needl}`, { avatarUrl: PHOTO });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.channel.avatarUrl, PHOTO);
  const list = (await api(a.token, 'GET', '/api/channels/dm')).data.channels;
  assert.equal(list.find((x) => x._id === needl).avatarUrl, PHOTO);
  const msgs = (await api(a.token, 'GET', `/api/channels/${needl}/messages`)).data.messages;
  assert.ok(msgs.some((m) => /changed the group photo/.test(m.content?.text || '')), 'activity line');
});

await check('12.2 photo can be removed; untrusted URLs and 1:1 chats are refused', async () => {
  const removed = await api(a.token, 'PUT', `/api/channels/${needl}`, { avatarUrl: null });
  assert.equal(removed.data.channel.avatarUrl, null);
  const bad = await api(a.token, 'PUT', `/api/channels/${needl}`, { avatarUrl: 'https://evil.example/x.jpg' });
  assert.equal(bad.status, 400);
  const oneToOne = await api(a.token, 'PUT', `/api/channels/${dm}`, { avatarUrl: PHOTO });
  assert.equal(oneToOne.status, 400);
  const foreign = await api(outsider.token, 'PUT', `/api/channels/${needl}`, { avatarUrl: PHOTO });
  assert.equal(foreign.status, 403);
});

await check('14.1 a new community has no photo (default icon), never a member\'s', async () => {
  const { spaceId } = await ward(a, [b], 'Photo Ward');
  const spaces = (await api(b.token, 'GET', '/api/spaces')).data.spaces;
  const s = spaces.find((x) => x._id === spaceId);
  assert.ok(!s.avatarUrl, 'no photo until an admin sets one');
  const bad = await api(a.token, 'PUT', `/api/spaces/${spaceId}`, { avatarUrl: 'https://evil.example/x.jpg' });
  assert.equal(bad.status, 400);
  const ok = await api(a.token, 'PUT', `/api/spaces/${spaceId}`, { avatarUrl: PHOTO });
  assert.equal(ok.status, 200);
  const member = await api(b.token, 'PUT', `/api/spaces/${spaceId}`, { avatarUrl: PHOTO });
  assert.equal(member.status, 403, 'members cannot change the community photo');
});

// ── Pinned chats ───────────────────────────────────────────────────────
await check('15.1 pin / unpin chats and communities; newest pin first; on /me', async () => {
  const { spaceId } = await ward(a, [b], 'Pin Ward');
  let r = await api(a.token, 'PUT', '/api/users/me/pins', { targetId: dm, pinned: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await api(a.token, 'PUT', '/api/users/me/pins', { targetId: spaceId, pinned: true });
  assert.deepEqual(r.data.pinnedChats, [spaceId, dm]);
  const me = (await api(a.token, 'GET', '/api/users/me')).data.user;
  assert.deepEqual(me.pinnedChats, [spaceId, dm]);
  r = await api(a.token, 'PUT', '/api/users/me/pins', { targetId: dm, pinned: false });
  assert.deepEqual(r.data.pinnedChats, [spaceId]);
});

await check('15.2 cannot pin a chat you are not in; at most 10 pins', async () => {
  const foreign = await api(outsider.token, 'PUT', '/api/users/me/pins', { targetId: dm, pinned: true });
  assert.equal(foreign.status, 403);
  const bad = await api(a.token, 'PUT', '/api/users/me/pins', { targetId: 'nope', pinned: true });
  assert.equal(bad.status, 400);
  const d = await doctor('Pin Many', { displayTitle: 'Dr' });
  for (let i = 0; i < 10; i++) {
    const p = await doctor(`Peer ${i}`, { displayTitle: 'Dr' });
    const ch = await dmBetween(d, p);
    const r = await api(d.token, 'PUT', '/api/users/me/pins', { targetId: ch, pinned: true });
    assert.equal(r.status, 200);
  }
  const extra = await doctor('Peer extra', { displayTitle: 'Dr' });
  const ch = await dmBetween(d, extra);
  const over = await api(d.token, 'PUT', '/api/users/me/pins', { targetId: ch, pinned: true });
  assert.equal(over.status, 400);
});

// ── @mentions inside a thread ──────────────────────────────────────────
await check('13.4 an @mention in a thread reply is stored and notifies the person', async () => {
  const { general } = await ward(a, [b, c], 'Thread Ward');
  const root = (await api(a.token, 'POST', `/api/channels/${general}/messages`, { type: 'text', content: { text: 'Bed 4 plan?' } })).data.message;
  const r = await api(b.token, 'POST', `/api/channels/${general}/messages/${root._id}/reply`, {
    type: 'text', content: { text: '@Chitra please review' }, mentions: [c.id],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual((r.data.message.mentions || []).map(String), [c.id]);
  let found = false;
  for (let i = 0; i < 20 && !found; i++) {
    const n = (await api(c.token, 'GET', '/api/notifications?type=mention')).data.notifications;
    found = n.some((x) => /mentioned you/.test(x.title || ''));
    if (!found) await new Promise((res) => setTimeout(res, 150));
  }
  assert.ok(found, 'mention notification for the thread reply');
});

// ── Support tickets ────────────────────────────────────────────────────
await check('7.1 bug report, feature request and feedback are all stored', async () => {
  for (const [path, body] of [
    ['/api/support/bug', { title: 'Crash on open', description: 'Steps…', steps: '1. Open' }],
    ['/api/support/feature', { title: 'Dark icons', description: 'Please', context: 'ICU nights' }],
    ['/api/support/feedback', { title: 'Great app', description: 'Thanks' }],
  ]) {
    const r = await api(a.token, 'POST', path, body);
    assert.equal(r.status, 201, `${path} ${JSON.stringify(r.body)}`);
    assert.ok(r.data.ticketId);
  }
});

console.log(results.join('\n'));
const total = results.length;
console.log(`Beta 12-13 (played, request note, photos, pins, thread mentions, support): ${passed}/${total} passed`);
if (passed !== total) process.exit(1);
