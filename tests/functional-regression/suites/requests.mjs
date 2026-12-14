import assert from 'node:assert/strict';
import { runModule } from '../src/module-runner.mjs';

const cases = [{
  id: 'FR-REQ-01', module: 'REQ',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), d = await identity('D');
    const first = await request('/api/message-requests', { method: 'POST', token: a.token, body: { toUserId: d.userId, introMessage: 'synthetic reverse collision' }, expectedStatus: 201 });
    const id = first.data.request.id;
    const reverse = await request('/api/message-requests', { method: 'POST', token: d.token, body: { toUserId: a.userId } });
    assert.equal(reverse.data.request.id, id);
    assert.equal(reverse.data.action, 'accept_incoming');
    for (const [caller, peer, direction] of [[a, d, 'sent'], [d, a, 'received']]) {
      const relationship = (await request(`/api/users/${peer.userId}/relationship`, { token: caller.token })).data;
      assert.equal(relationship.canMessage, false);
      assert.equal(relationship.pendingRequest.id, id);
      assert.equal(relationship.pendingRequest.direction, direction);
      await request('/api/channels/dm', { method: 'POST', token: caller.token, body: { userId: peer.userId }, expectedStatus: 403 });
    }
    const sent = await request('/api/message-requests?direction=sent', { token: a.token });
    const received = await request('/api/message-requests?direction=received', { token: d.token });
    assert.equal(sent.data.requests.filter((item) => item.id === id).length, 1);
    assert.equal(received.data.requests.filter((item) => item.id === id).length, 1);
    assert.equal(received.data.requests.find((item) => item.id === id).direction, 'received');
    const count = await request('/api/message-requests/pending-count', { token: d.token });
    assert.equal(count.data.count, 1);
    await db(async (connection) => {
      const records = await connection.collection('messagerequests').find({ $or: [{ fromUserId: new connection.base.Types.ObjectId(a.userId), toUserId: new connection.base.Types.ObjectId(d.userId) }, { fromUserId: new connection.base.Types.ObjectId(d.userId), toUserId: new connection.base.Types.ObjectId(a.userId) }] }).toArray();
      assert.equal(records.length, 1);
      assert.equal(String(records[0]._id), id);
      assert.equal(records[0].status, 'pending');
    });
  },
}, {
  id: 'FR-REQ-03', module: 'REQ',
  prerequisiteSeed: 'Accepted and declined statuses set directly after real request creation to isolate list/filter serialization; transition behavior is exercised separately',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), d = await identity('D'), e = await identity('E'), f = await identity('F');
    for (const person of [d, e, f]) await request('/api/users/me', { method: 'PUT', token: person.token, body: { notifications: { allowMessageRequestsFromAnyone: true } } });
    await request('/api/users/me', {
      method: 'PUT', token: a.token,
      body: { name: 'Synthetic Alex', displayTitle: 'Dr', institution: 'Fictional Clinic' },
    });
    const defaultIntro = "Hi, I'm Dr Synthetic Alex from Fictional Clinic. I'd like to connect on Vocle.";
    const requests = [];
    for (const [person, introMessage] of [[d, ''], [e, 'X'.repeat(280)], [f, 'Synthetic declined intro']]) {
      const created = await request('/api/message-requests', { method: 'POST', token: a.token, body: { toUserId: person.userId, introMessage }, expectedStatus: 201 });
      const stored = created.data.request.introMessage;
      const expectedIntro = introMessage || defaultIntro;
      assert.equal(stored, expectedIntro);
      requests.push({ person, introMessage: expectedIntro, id: created.data.request.id });
    }
    const rejected = await request('/api/message-requests', { method: 'POST', token: a.token, body: { toUserId: f.userId, introMessage: 'Y'.repeat(281) }, expectedStatus: 400 });
    assert.equal(rejected.payload.success, false);
    await db(async (connection) => {
      const ids = requests.map((item) => new connection.base.Types.ObjectId(item.id));
      assert.equal(await connection.collection('messagerequests').countDocuments({ _id: { $in: ids } }), 3);
      assert.equal((await connection.collection('messagerequests').updateOne({ _id: ids[1] }, { $set: { status: 'accepted' } })).modifiedCount, 1);
      assert.equal((await connection.collection('messagerequests').updateOne({ _id: ids[2] }, { $set: { status: 'declined' } })).modifiedCount, 1);
    });
    const list = async (person, direction, status) => (await request(`/api/message-requests?direction=${direction}&status=${status}`, { token: person.token })).data.requests;
    for (const [index, status] of ['pending', 'accepted', 'declined'].entries()) {
      const expected = requests[index];
      const sent = await list(a, 'sent', status);
      const all = await list(a, 'all', status);
      const received = await list(expected.person, 'received', status);
      for (const items of [sent, all, received]) {
        assert.deepEqual(items.map((item) => item.id), [expected.id]);
        assert.equal(items[0].introMessage, expected.introMessage);
      }
      assert.equal(sent[0].direction, 'sent');
      assert.equal(received[0].direction, 'received');
      assert.equal(sent[0].peer.id || sent[0].peer._id, expected.person.userId);
      assert.equal(received[0].peer.id || received[0].peer._id, a.userId);
    }
    assert.deepEqual(await list(a, 'received', 'pending'), []);
    const counts = await Promise.all([a, d, e, f].map((person) => request('/api/message-requests/pending-count', { token: person.token })));
    assert.deepEqual(counts.map((item) => item.data.count), [0, 1, 0, 0]);
    await db(async (connection) => {
      const persisted = await connection.collection('messagerequests').find({ fromUserId: new connection.base.Types.ObjectId(a.userId) }).toArray();
      assert.deepEqual(new Set(persisted.map((item) => item.status)), new Set(['pending', 'accepted', 'declined']));
      assert.equal(persisted.length, 3, 'Overlength intro must not create another record');
      for (const item of requests) {
        assert.equal(persisted.find(row => String(row._id) === item.id)?.introMessage, item.introMessage);
      }
    });
  },
}, {
  id: 'FR-REQ-04', module: 'REQ',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), b = await identity('B'), c = await identity('C');
    for (const person of [b, c]) await request('/api/users/me', { method: 'PUT', token: person.token, body: { notifications: { allowMessageRequestsFromAnyone: true } } });
    const sendTo = async (person) => (await request('/api/message-requests', { method: 'POST', token: a.token, body: { toUserId: person.userId, introMessage: `Synthetic transition ${person.label}` }, expectedStatus: 201 })).data.request.id;
    const declineId = await sendTo(c);
    const declined = await request(`/api/message-requests/${declineId}/decline`, { method: 'POST', token: c.token });
    assert.equal(declined.data.request.status, 'declined');
    for (const action of ['decline', 'accept']) {
      const rejected = await request(`/api/message-requests/${declineId}/${action}`, { method: 'POST', token: c.token, expectedStatus: 400 });
      assert.equal(rejected.payload.success, false);
    }
    const cCount = await request('/api/message-requests/pending-count', { token: c.token });
    assert.equal(cCount.data.count, 0);
    await db(async (connection) => {
      const stored = await connection.collection('messagerequests').findOne({ _id: new connection.base.Types.ObjectId(declineId) });
      assert.equal(stored.status, 'declined');
      assert.equal(await connection.collection('channels').countDocuments({ type: 'direct', members: new connection.base.Types.ObjectId(c.userId) }), 0);
    });
    const acceptId = await sendTo(b);
    const accepted = await request(`/api/message-requests/${acceptId}/accept`, { method: 'POST', token: b.token });
    assert.equal(accepted.data.request.status, 'accepted');
    assert.ok(accepted.data.channel._id);
    const bCount = await request('/api/message-requests/pending-count', { token: b.token });
    assert.equal(bCount.data.count, 0);
    const repeated = await request(`/api/message-requests/${acceptId}/accept`, { method: 'POST', token: b.token, expectedStatus: 200 });
    assert.equal(repeated.data.channel._id, accepted.data.channel._id);
    const rejected = await request(`/api/message-requests/${acceptId}/decline`, { method: 'POST', token: b.token, expectedStatus: 400 });
    assert.equal(rejected.payload.success, false);
    await db(async (connection) => {
      const stored = await connection.collection('messagerequests').findOne({ _id: new connection.base.Types.ObjectId(acceptId) });
      assert.equal(stored.status, 'accepted');
      const channels = await connection.collection('channels').find({ type: 'direct', members: { $all: [new connection.base.Types.ObjectId(a.userId), new connection.base.Types.ObjectId(b.userId)] } }).toArray();
      assert.equal(channels.length, 1, 'Successful accept must open exactly one DM');
    });
  },
}, {
  id: 'FR-REQ-05', module: 'REQ', mongoFailpoint: true,
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), b = await identity('B');
    await request('/api/users/me', { method: 'PUT', token: b.token, body: { notifications: { allowMessageRequestsFromAnyone: true } } });
    const created = await request('/api/message-requests', { method: 'POST', token: a.token, body: { toUserId: b.userId, introMessage: 'Synthetic interrupted acceptance' }, expectedStatus: 201 });
    const id = created.data.request.id;
    await db(async (connection) => {
      const result = await connection.db.admin().command({
        configureFailPoint: 'failCommand', mode: { times: 1 },
        // Authentication and request middleware can issue findAndModify too.
        // Restrict the disposable fault to the DM upsert's collection so the
        // failure occurs after request.save(), at the intended lifecycle edge.
        data: {
          failCommands: ['findAndModify'],
          namespace: `${connection.db.databaseName}.channels`,
          errorCode: 42,
        },
      });
      assert.equal(result.ok, 1, 'Disposable MongoDB did not arm the findAndModify fault');
    });
    const interrupted = await request(`/api/message-requests/${id}/accept`, { method: 'POST', token: b.token, expectedStatus: 500 });
    assert.equal(interrupted.payload.success, false);
    await db(async (connection) => {
      const record = await connection.collection('messagerequests').findOne({ _id: new connection.base.Types.ObjectId(id) });
      assert.equal(record.status, 'accepted', 'The injected fault must occur after the request state write');
      const dmCount = await connection.collection('channels').countDocuments({ type: 'direct', members: { $all: [new connection.base.Types.ObjectId(a.userId), new connection.base.Types.ObjectId(b.userId)] } });
      assert.equal(dmCount, 0);
    });
    const acceptedList = await request('/api/message-requests?direction=received&status=accepted', { token: b.token });
    assert.deepEqual(acceptedList.data.requests.map((item) => item.id), [id]);
    const dms = await request('/api/channels/dm', { token: b.token });
    assert.ok(!dms.data.channels.some((channel) => channel.members?.some((member) => member._id === a.userId)));
    const retry = await request(`/api/message-requests/${id}/accept`, { method: 'POST', token: b.token, expectedStatus: 200 });
    assert.equal(retry.data.request.status, 'accepted');
    assert.ok(retry.data.channel._id);
    await db(async (connection) => {
      const record = await connection.collection('messagerequests').findOne({ _id: new connection.base.Types.ObjectId(id) });
      assert.equal(record.status, 'accepted');
      const channels = await connection.collection('channels').find({ type: 'direct', members: { $all: [new connection.base.Types.ObjectId(a.userId), new connection.base.Types.ObjectId(b.userId)] } }).toArray();
      assert.equal(channels.length, 1, 'Accept retry must recover exactly one DM');
      assert.equal(String(channels[0]._id), retry.data.channel._id);
    });
  },
}, {
  id: 'FR-REQ-02', module: 'REQ',
  prerequisiteSeed: 'Accepted and blocked pairs inserted as prerequisites to exercise request creation boundaries',
  run: async ({ identity, request, db }) => {
    const a = await identity('A'), b = await identity('B'), e = await identity('E');
    const initialRecords = await db(async (connection) => connection.collection('messagerequests').countDocuments({}));
    let seededId;
    await db(async (connection) => {
      const objectId = (value) => new connection.base.Types.ObjectId(value);
      const requests = connection.collection('messagerequests');
      const seeded = await requests.insertOne({ fromUserId: objectId(a.userId), toUserId: objectId(b.userId), status: 'accepted', introMessage: 'synthetic prerequisite', createdAt: new Date(), updatedAt: new Date() });
      seededId = String(seeded.insertedId);
      await requests.insertOne({ fromUserId: objectId(e.userId), toUserId: objectId(a.userId), status: 'blocked', createdAt: new Date(), updatedAt: new Date() });
    });
    const pendingBefore = await Promise.all([a, b, e].map((person) => request('/api/message-requests/pending-count', { token: person.token })));
    const notificationCountBefore = await db(async (connection) => connection.collection('notifications').countDocuments({ userId: { $in: [a, b, e].map((person) => new connection.base.Types.ObjectId(person.userId)) } }));
    const boundaries = [
      [{ toUserId: a.userId }, 400],
      [{ toUserId: '000000000000000000000001' }, 404],
      [{ toUserId: b.userId }, 400],
      [{ toUserId: e.userId }, 403],
    ];
    for (const [body, status] of boundaries) {
      const denied = await request('/api/message-requests', { method: 'POST', token: a.token, body, expectedStatus: status });
      assert.equal(denied.payload.success, false);
    }
    const blocked = (await request(`/api/users/${e.userId}/relationship`, { token: a.token })).data;
    assert.equal(blocked.canRequest, false);
    assert.equal(blocked.canMessage, false);
    const pendingAfter = await Promise.all([a, b, e].map((person) => request('/api/message-requests/pending-count', { token: person.token })));
    assert.deepEqual(pendingAfter.map((item) => item.data.count), pendingBefore.map((item) => item.data.count));
    await db(async (connection) => {
      const records = await connection.collection('messagerequests').find({}).toArray();
      assert.equal(records.length, initialRecords + 2);
      assert.equal(records.filter((item) => String(item._id) === seededId && item.status === 'accepted').length, 1);
      assert.equal(records.filter((item) => item.status === 'blocked').length, 1);
      const notifications = await connection.collection('notifications').countDocuments({ userId: { $in: [a, b, e].map((person) => new connection.base.Types.ObjectId(person.userId)) } });
      assert.equal(notifications, notificationCountBefore);
    });
  },
}];

// Request statuses and opt-in preferences change shared relationship state.
// A fresh backend and database per case keeps each transition independent.
for (const item of cases) await runModule(`requests-${item.id.slice(-2).toLowerCase()}`, [item]);
