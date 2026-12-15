import assert from 'node:assert/strict';
import { runModule } from '../src/module-runner.mjs';
import { backendRoot } from '../src/config.mjs';
import { connectSocket, waitFor } from '../src/socket.mjs';

const cases = [{
  id: 'FR-SPC-01', module: 'SPC',
  run: async ({ identity, request, db }) => {
    const a = await identity('A');
    const valid = [
      { name: 'AB', type: 'department', description: 'D'.repeat(300) },
      { name: 'S'.repeat(100), type: 'department', description: '' },
    ];
    const createdIds = [];
    for (const body of valid) {
      const created = await request('/api/spaces', { method: 'POST', token: a.token, body, expectedStatus: 201 });
      assert.equal(created.data.space.name, body.name);
      createdIds.push(created.data.space._id);
      const detail = await request(`/api/spaces/${created.data.space._id}`, { token: a.token });
      assert.equal(detail.data.space.name, body.name);
      assert.equal(detail.data.space.description, body.description);
      assert.deepEqual(new Set(detail.data.space.channels.map((item) => item.name)), new Set(['general', 'emergency', 'academics']));
    }
    const invalid = [
      { name: 'A', type: 'department' },
      { name: 'N'.repeat(101), type: 'department' },
      { name: 'Valid', type: 'department', description: 'D'.repeat(301) },
      { name: 'Valid', type: 'fictional-type' },
    ];
    for (const body of invalid) {
      const rejected = await request('/api/spaces', { method: 'POST', token: a.token, body, expectedStatus: 400 });
      assert.equal(rejected.payload.success, false);
    }
    await db(async (connection) => {
      const spaces = await connection.collection('spaces').find({ createdBy: { $exists: true } }).toArray();
      assert.deepEqual(new Set(spaces.map((item) => String(item._id))), new Set(createdIds));
      const channels = await connection.collection('channels').countDocuments({ spaceId: { $in: spaces.map((item) => item._id) } });
      assert.equal(channels, 6, 'Rejected creates must leave no partial spaces or channels');
    });
  },
}, {
  id: 'FR-SPC-02', module: 'SPC',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), b = await identity('B'), c = await identity('C');
    const space = (await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Invite Rotation', type: 'department' }, expectedStatus: 201 })).data.space;
    const lower = space.inviteCode.toLowerCase();
    const preview = await request(`/api/spaces/invite/${lower}`, { token: b.token });
    assert.equal(preview.data.invite.inviteCode, space.inviteCode);
    assert.equal(preview.data.invite.alreadyMember, false);
    await request('/api/spaces/join', { method: 'POST', token: b.token, body: { inviteCode: lower } });
    const after = await request(`/api/spaces/invite/${lower}`, { token: b.token });
    assert.equal(after.data.invite.alreadyMember, true);
    const rotated = await request(`/api/spaces/${space._id}/invite`, { method: 'POST', token: a.token });
    assert.notEqual(rotated.data.inviteCode, space.inviteCode);
    await request(`/api/spaces/invite/${lower}`, { token: c.token, expectedStatus: 404 });
    const newPreview = await request(`/api/spaces/invite/${rotated.data.inviteCode.toLowerCase()}`, { token: c.token });
    assert.equal(newPreview.data.invite.inviteCode, rotated.data.inviteCode);
    await request('/api/spaces/join', { method: 'POST', token: c.token, body: { inviteCode: rotated.data.inviteCode.toLowerCase() } });
    await db(async (connection) => {
      const stored = await connection.collection('spaces').findOne({ _id: new connection.base.Types.ObjectId(space._id) });
      assert.equal(stored.inviteCode, rotated.data.inviteCode);
      assert.deepEqual(new Set(stored.members.map((item) => String(item.userId))), new Set([a.userId, b.userId, c.userId]));
    });
  },
}, {
  id: 'FR-SPC-04', module: 'SPC',
  prerequisiteSeed: 'C space role promoted to admin directly; no promotion route exists',
  run: async ({ identity, request, db, origin }) => {
    const a = await identity('A'), b = await identity('B'), c = await identity('C'), d = await identity('D');
    const created = (await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Roles', type: 'department' }, expectedStatus: 201 })).data;
    const { space } = created;
    for (const person of [b, c]) await request('/api/spaces/join', { method: 'POST', token: person.token, body: { inviteCode: space.inviteCode } });
    await db(async (connection) => {
      const changed = await connection.collection('spaces').updateOne({ _id: new connection.base.Types.ObjectId(space._id), 'members.userId': new connection.base.Types.ObjectId(c.userId) }, { $set: { 'members.$.role': 'admin' } });
      assert.equal(changed.modifiedCount, 1);
    });
    const ownerChange = await request(`/api/spaces/${space._id}`, { method: 'PUT', token: a.token, body: { name: 'Synthetic Roles Updated' } });
    assert.equal(ownerChange.data.space.name, 'Synthetic Roles Updated');
    const adminChange = await request(`/api/spaces/${space._id}`, { method: 'PUT', token: c.token, body: { description: 'Admin saved setting', settings: { requireApproval: true } } });
    assert.equal(adminChange.data.space.settings.requireApproval, true);
    await request(`/api/spaces/${space._id}`, { method: 'PUT', token: b.token, body: { name: 'Forbidden Name' }, expectedStatus: 403 });
    await request(`/api/spaces/${space._id}/members/${a.userId}`, { method: 'DELETE', token: b.token, expectedStatus: 403 });
    const reread = await request(`/api/spaces/${space._id}`, { token: a.token });
    assert.equal(reread.data.space.name, 'Synthetic Roles Updated');
    assert.equal(reread.data.space.description, 'Admin saved setting');
    assert.equal(reread.data.space.settings.requireApproval, true);
    const path = `/api/spaces/${space._id}/members`;
    const add = (actor, expectedStatus = 200) => request(path, { method: 'POST', token: actor.token, body: { userIds: [d.userId, d.userId] }, expectedStatus });
    await add(b, 403);
    const skipped = (await add(c, 400)).data;
    assert.deepEqual(skipped.added, []);
    assert.deepEqual(skipped.skipped.map((item) => [item.userId, item.reason]), [[d.userId, 'privacy']]);
    const channelId = created.channels.find((channel) => channel.name === 'general')._id;
    const timeline = `/api/channels/${channelId}/messages`;
    const prior = (await request(timeline, { method: 'POST', token: a.token, body: { content: { text: 'Synthetic history before admin add' } }, expectedStatus: 201 })).data.message;
    await request(timeline, { token: d.token, expectedStatus: 403 });
    await request('/api/users/me', { method: 'PUT', token: d.token, body: { notifications: { allowGroupAddsFromAnyone: true } } });
    const socket = await connectSocket(null, origin, d.token);
    try {
      const alert = waitFor(socket, 'new_notification', (event) => event?.type === 'space_invite' && event.referenceId === space._id);
      assert.deepEqual((await add(c)).data.added.map((item) => item._id), [d.userId]);
      assert.equal((await alert).metadata.spaceId, space._id);
      const messages = (await request(timeline, { token: d.token })).data.messages;
      assert.equal(messages.find((item) => item._id === prior._id)?.content.text, 'Synthetic history before admin add');
      const activity = messages.filter((item) => item.type === 'system' && item.content.systemEvent === 'member_added');
      assert.deepEqual(activity.map((item) => item.content.targetUserIds), [[d.userId]]);
      assert.equal(activity[0].senderId._id, c.userId);
    } finally { socket.disconnect(); }
    await db(async (connection) => {
      const stored = await connection.collection('spaces').findOne({ _id: new connection.base.Types.ObjectId(space._id) });
      assert.equal(stored.members.find((item) => String(item.userId) === a.userId).role, 'owner');
      assert.equal(stored.members.find((item) => String(item.userId) === c.userId).role, 'admin');
      assert.deepEqual(stored.members.filter((item) => String(item.userId) === d.userId).map((item) => item.role), ['member']);
      assert.equal(stored.name, 'Synthetic Roles Updated');
    });
  },
}, {
  id: 'FR-SPC-05', module: 'SPC',
  run: async ({ identity, request }) => {
    const a = await identity('A');
    const space = (await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Presence Rank', type: 'department' }, expectedStatus: 201 })).data.space;
    const ranked = [
      ['B', 'on_call', 0], ['C', 'in_ot', 1], ['D', 'on_rounds', 1], ['E', 'in_icu', 1],
      ['F', 'available', 2], ['G', 'do_not_disturb', 3], ['H', 'off_duty', 4],
    ];
    const byId = new Map();
    for (const [label, status, rank] of ranked) {
      const person = await identity(label);
      byId.set(person.userId, rank);
      await request('/api/spaces/join', { method: 'POST', token: person.token, body: { inviteCode: space.inviteCode } });
      const updated = await request('/api/users/me/availability', { method: 'PUT', token: person.token, body: { status } });
      assert.equal(updated.data.availability.status, status);
    }
    const members = (await request(`/api/spaces/${space._id}/members`, { token: a.token })).data.members;
    const selected = members.filter((person) => byId.has(person._id));
    assert.equal(selected.length, ranked.length);
    const ranks = selected.map((person) => byId.get(person._id));
    assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y));
    assert.equal(ranks[0], 0);
    assert.equal(ranks.at(-1), 4);
  },
}, {
  id: 'FR-SPC-06', module: 'SPC', timeoutMs: 30000,
  run: async ({ identity, request, db, origin }) => {
    const a = await identity('A'), b = await identity('B'), c = await identity('C');
    const space = (await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Revocation', type: 'department' }, expectedStatus: 201 })).data.space;
    for (const person of [b, c]) await request('/api/spaces/join', { method: 'POST', token: person.token, body: { inviteCode: space.inviteCode } });
    const sockets = [];
    const sync = async (socket) => {
      const acknowledged = waitFor(socket, 'sync_space_rooms', (payload) => typeof payload?.spaceCount === 'number');
      socket.emit('sync_space_rooms');
      const response = await acknowledged;
      assert.equal(response.success, true);
      return response.spaceCount;
    };
    try {
      const owner = await connectSocket(backendRoot, origin, a.token);
      const leaving = await connectSocket(backendRoot, origin, b.token);
      const removed = await connectSocket(backendRoot, origin, c.token);
      sockets.push(owner, leaving, removed);
      assert.equal(await sync(leaving), 1);
      assert.equal(await sync(removed), 1);
      const probe = async (note, peers) => {
        const predicate = (event) => event?.userId === a.userId && event?.availability?.note === note;
        const ownerEvent = waitFor(owner, 'presence_update', predicate, 3000);
        const unexpected = peers.map((socket) => waitFor(socket, 'presence_update', predicate, 1500).then(() => true, () => false));
        const updated = await request('/api/users/me/availability', { method: 'PUT', token: a.token, body: { status: 'on_call', note } });
        assert.equal(updated.data.availability.note, note);
        await ownerEvent;
        return Promise.all(unexpected);
      };
      await request(`/api/spaces/${space._id}/leave`, { method: 'POST', token: b.token });
      await request(`/api/spaces/${space._id}/members/${c.userId}`, { method: 'DELETE', token: a.token });
      const immediateLeaks = await probe('synthetic-immediate-revocation', [leaving, removed]);
      assert.deepEqual(immediateLeaks, [false, false], 'REST revocation did not immediately evict sockets from the space room');
      for (const person of [b, c]) {
        const list = await request('/api/spaces', { token: person.token });
        assert.ok(!list.data.spaces.some((item) => item._id === space._id));
        await request(`/api/spaces/${space._id}`, { token: person.token, expectedStatus: 403 });
      }
      const search = await request(`/api/users/search?q=${encodeURIComponent('Synthetic')}&spaceId=${space._id}`, { token: a.token });
      assert.ok(!search.data.users.some((user) => [b.userId, c.userId].includes(user._id)));
      const members = await request(`/api/spaces/${space._id}/members`, { token: a.token });
      assert.deepEqual(members.data.members.map((member) => member._id), [a.userId]);
      await db(async (connection) => {
        const stored = await connection.collection('spaces').findOne({ _id: new connection.base.Types.ObjectId(space._id) });
        assert.deepEqual(stored.members.map((member) => String(member.userId)), [a.userId]);
      });
      assert.equal(await sync(leaving), 0);
      assert.equal(await sync(removed), 0);
      const afterSyncLeaks = await probe('synthetic-post-sync-revocation', [leaving, removed]);
      leaving.disconnect(); removed.disconnect();
      const reconnectedB = await connectSocket(backendRoot, origin, b.token);
      const reconnectedC = await connectSocket(backendRoot, origin, c.token);
      sockets.push(reconnectedB, reconnectedC);
      assert.equal(await sync(reconnectedB), 0);
      assert.equal(await sync(reconnectedC), 0);
      const afterReconnectLeaks = await probe('synthetic-post-reconnect-revocation', [reconnectedB, reconnectedC]);
      assert.deepEqual(afterReconnectLeaks, [false, false], 'Revoked users rejoined a space room after reconnect');
      assert.deepEqual(afterSyncLeaks, [false, false], 'Explicit room sync left revoked users subscribed to a space room');
    } finally { for (const socket of sockets) socket.disconnect(); }
  },
}, {
  id: 'FR-SPC-03', module: 'SPC',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), b = await identity('B');
    const created = await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Pending Approval', type: 'department' }, expectedStatus: 201 });
    const space = created.data.space;
    const updated = await request(`/api/spaces/${space._id}`, { method: 'PUT', token: a.token, body: { settings: { requireApproval: true } } });
    assert.equal(updated.data.space.settings.requireApproval, true);
    for (let attempt = 0; attempt < 2; attempt++) {
      const joined = await request('/api/spaces/join', { method: 'POST', token: b.token, body: { inviteCode: space.inviteCode } });
      assert.match(joined.payload.message, /waiting for admin approval/i);
      assert.equal(joined.data.pending, true);
      assert.equal(joined.data.spaceId, space._id);
    }
    const list = await request('/api/spaces', { token: b.token });
    assert.ok(!list.data.spaces.some((item) => item._id === space._id));
    await request(`/api/spaces/${space._id}`, { token: b.token, expectedStatus: 403 });
    await db(async (connection) => {
      const stored = await connection.collection('spaces').findOne({ _id: new connection.base.Types.ObjectId(space._id) });
      assert.equal(stored.pendingRequests.length, 1);
      assert.equal(String(stored.pendingRequests[0].userId), b.userId);
      assert.ok(!stored.members.some((member) => String(member.userId) === b.userId));
    });
    const pendingList = await request(`/api/spaces/${space._id}/pending`, { token: a.token });
    assert.equal(pendingList.data.pending.length, 1);
    assert.equal(String(pendingList.data.pending[0].userId), b.userId);
    assert.equal(String(pendingList.data.pending[0].user?._id || pendingList.data.pending[0].user?.id), b.userId);
    await request(`/api/spaces/${space._id}/pending`, { token: b.token, expectedStatus: 403 });
    const approved = await request(`/api/spaces/${space._id}/pending/${b.userId}/approve`, { method: 'POST', token: a.token });
    assert.equal(approved.data.space.members.find((member) => member.userId === b.userId)?.role, 'member');
    assert.deepEqual(new Set(approved.data.channels.map((channel) => channel.name)), new Set(['general', 'emergency', 'academics']));
    const approvedList = await request('/api/spaces', { token: b.token });
    assert.ok(approvedList.data.spaces.some((item) => item._id === space._id));
    const approvedDetail = await request(`/api/spaces/${space._id}`, { token: b.token });
    assert.equal(approvedDetail.data.space._id, space._id);
    assert.deepEqual(new Set(approvedDetail.data.space.channels.map((channel) => channel.name)), new Set(['general', 'emergency', 'academics']));
    await db(async (connection) => {
      const stored = await connection.collection('spaces').findOne({ _id: new connection.base.Types.ObjectId(space._id) });
      assert.equal(stored.pendingRequests.length, 0);
      assert.equal(stored.members.find((member) => String(member.userId) === b.userId)?.role, 'member');
    });
  },
}, {
  id: 'FR-SPC-07', module: 'SPC',
  run: async ({ identity, request }) => {
    const [admin, member] = await Promise.all([identity('A'), identity('B')]);
    const photo = 'https://res.cloudinary.com/demo/image/upload/v1/medcollab/avatars/u/community.jpg';
    const peerPhoto = 'https://res.cloudinary.com/demo/image/upload/v1/medcollab/avatars/u/member.jpg';
    const trusted = (person, avatarUrl) => request('/api/users/me', {
      method: 'PUT', token: person.token, body: { avatarUrl },
    });
    await trusted(member, peerPhoto);
    const { space } = (await request('/api/spaces', {
      method: 'POST', token: admin.token, body: { name: 'Synthetic Community Photo', type: 'department' }, expectedStatus: 201,
    })).data;
    await request('/api/spaces/join', { method: 'POST', token: member.token, body: { inviteCode: space.inviteCode } });
    const path = '/api/spaces/' + space._id;
    const inspect = async () => (await request(path, { token: member.token })).data.space.avatarUrl ?? null;
    const update = (person, avatarUrl, expectedStatus = 200) => request(path, {
      method: 'PUT', token: person.token, body: { avatarUrl }, expectedStatus,
    });
    assert.equal(await inspect(), null);
    await update(member, photo, 403);
    await update(admin, 'https://synthetic.invalid/evidence.jpg', 400);
    assert.equal(await inspect(), null);
    assert.equal((await update(admin, photo)).data.space.avatarUrl, photo);
    assert.equal(await inspect(), photo);
    await update(member, null, 403);
    assert.equal(await inspect(), photo);
    await update(admin, null);
    assert.equal(await inspect(), null);
    assert.equal((await request('/api/users/me', { token: member.token })).data.user.avatarUrl, peerPhoto);
  },
}];

// Membership and room state must be independent for each lifecycle case.
for (const item of cases) await runModule(`spaces-${item.id.slice(-2).toLowerCase()}`, [item]);
