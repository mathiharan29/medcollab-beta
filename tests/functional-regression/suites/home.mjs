import assert from 'node:assert/strict';
import { createIdentity } from '../src/fixtures.mjs';
import { runModule } from '../src/module-runner.mjs';

await runModule('home', [{
  id: 'FR-HOME-04', module: 'HOME', timeoutMs: 60000,
  run: async ({ identity, request, db, inbox }) => {
    const [a, b, c] = await Promise.all([identity('A'), identity('B'), identity('C')]);
    const createSpace = (person, name) => request('/api/spaces', {
      method: 'POST', token: person.token, body: { name, type: 'department' }, expectedStatus: 201,
    });
    const { space, channels } = (await createSpace(a, 'Synthetic Pin Ward')).data;
    const foreign = (await createSpace(b, 'Synthetic Foreign Ward')).data.space._id;
    for (const person of [b, c]) {
      await request('/api/spaces/join', {
        method: 'POST', token: person.token, body: { inviteCode: space.inviteCode },
      });
    }
    const consent = (await request('/api/message-requests', {
      method: 'POST', token: a.token, body: { toUserId: b.userId }, expectedStatus: 201,
    })).data.request;
    await request('/api/message-requests/' + consent.id + '/accept', { method: 'POST', token: b.token });
    const dm = (await request('/api/channels/dm', {
      method: 'POST', token: a.token, body: { userId: b.userId },
    })).data.channel._id;
    const needl = (await request('/api/channels/dm/group', {
      method: 'POST', token: a.token, body: { userIds: [b.userId, c.userId] },
    })).data.channel._id;
    const targets = [dm, needl, space._id, ...channels.map(channel => channel._id)];
    while (targets.length < 11) {
      const { channel } = (await request('/api/spaces/' + space._id + '/channels', {
        method: 'POST', token: a.token, body: { name: 'pin-fixture-' + targets.length }, expectedStatus: 201,
      })).data;
      targets.push(channel._id);
    }
    const update = (targetId, pinned, expectedStatus = 200) => request('/api/users/me/pins', {
      method: 'PUT', token: a.token, body: { targetId, pinned }, expectedStatus,
    });
    const read = async (person) =>
      (await request('/api/users/me', { token: person.token })).data.user.pinnedChats || [];
    const expected = [];
    for (const id of targets.slice(0, 10)) {
      expected.unshift(id);
      assert.deepEqual((await update(id, true)).data.pinnedChats, expected);
    }
    const repin = expected.pop();
    expected.unshift(repin);
    assert.deepEqual((await update(repin, true)).data.pinnedChats, expected);
    await update(targets[10], true, 400);
    await update(foreign, true, 403);
    await update('invalid-target', true, 400);
    assert.deepEqual(await read(a), expected);

    const removed = expected.splice(2, 1)[0];
    assert.deepEqual((await update(removed, false)).data.pinnedChats, expected);
    assert.equal(expected.length, 9);
    const secondSession = await createIdentity(request, inbox, 'A');
    assert.equal(secondSession.userId, a.userId);
    assert.deepEqual(await read(secondSession), expected);
    assert.deepEqual(await read(b), []);
    await db(async connection => {
      const stored = await connection.collection('users').findOne({ _id: new connection.base.Types.ObjectId(a.userId) });
      assert.deepEqual(stored.pinnedChats.map(String), expected);
    });
  },
}]);
