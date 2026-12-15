import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runModule } from '../src/module-runner.mjs';
import { createHttp } from '../src/http.mjs';
import { outputRoot } from '../src/config.mjs';
import { startBackend, stopChild } from '../src/runner.mjs';

async function ticket(db, id) {
  return db((connection) => connection.collection('supporttickets').findOne({ _id: new connection.base.Types.ObjectId(id) }));
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const cases = [{
  id: 'FR-SUP-01', module: 'SUP',
  run: async ({ identity, request, db }) => {
    const a = await identity('A');
    const created = [];
    for (const type of ['bug', 'feature', 'feedback']) {
      const title = `Synthetic ${type} title`;
      const description = `Synthetic ${type} description`;
      const response = await request(`/api/support/${type}`, { method: 'POST', token: a.token, body: { title, description }, expectedStatus: 201 });
      assert.ok(response.data.ticketId);
      const row = await ticket(db, response.data.ticketId);
      assert.equal(row.type, type);
      assert.equal(row.title, title);
      assert.equal(row.description, description);
      assert.equal(row.status, 'open');
      assert.equal(String(row.userId), a.userId);
      assert.equal(row.userName, 'Dr Synthetic A');
      created.push(row._id);
      for (const invalid of [{ title: ' ', description }, { title, description: ' ' }]) await request(`/api/support/${type}`, { method: 'POST', token: a.token, body: invalid, expectedStatus: 400 });
    }
    await db(async (connection) => assert.equal(await connection.collection('supporttickets').countDocuments({ userId: new connection.base.Types.ObjectId(a.userId) }), created.length));
  },
}, {
  id: 'FR-SUP-02', module: 'SUP',
  run: async ({ identity, request, db }) => {
    const a = await identity('A');
    const title = `  ${'T'.repeat(201)}  `, description = `  ${'D'.repeat(5001)}  `;
    for (const [type, field] of [['bug', 'steps'], ['feature', 'context']]) {
      const body = { title, description, [field]: `  ${'X'.repeat(3001)}  ` };
      const response = await request(`/api/support/${type}`, { method: 'POST', token: a.token, body, expectedStatus: 201 });
      const row = await ticket(db, response.data.ticketId);
      assert.equal(row.title, 'T'.repeat(200));
      assert.equal(row.description, 'D'.repeat(5000));
      assert.equal(row[field], 'X'.repeat(3000));
      assert.equal(String(row.userId), a.userId);
    }
  },
}, {
  id: 'FR-SUP-03', module: 'SUP', timeoutMs: 45000,
  run: async ({ identity, request, db, uri, inbox }) => {
    const a = await identity('A');
    let notifications;
    try { notifications = await request('/api/dev/seed-notifications', { method: 'POST', token: a.token }); }
    catch (error) { if (error.detail?.status !== 400) throw error; notifications = { status: 400, payload: error.detail.payload }; }
    const inboxResult = await request('/api/notifications', { token: a.token });
    if (notifications.status === 200) {
      assert.equal(notifications.data.count, 3);
      assert.deepEqual(new Set(inboxResult.data.notifications.map((item) => item.type)), new Set(['new_message', 'mention', 'handoff_received']));
    } else assert.equal(inboxResult.data.notifications.length, 0);
    const noSpaceConversation = await request('/api/dev/seed-conversation', { method: 'POST', token: a.token, expectedStatus: 400 });
    const noSpaceHandoff = await request('/api/dev/seed-handoff', { method: 'POST', token: a.token, expectedStatus: 400 });
    assert.match(noSpaceConversation.payload.message, /Join or create a group/);
    assert.match(noSpaceHandoff.payload.message, /Join a group/);
    const space = (await request('/api/spaces', { method: 'POST', token: a.token, body: { name: 'Synthetic Dev Seed Space', type: 'department' }, expectedStatus: 201 })).data.space;
    const conversation = await request('/api/dev/seed-conversation', { method: 'POST', token: a.token });
    const handoff = await request('/api/dev/seed-handoff', { method: 'POST', token: a.token });
    assert.ok(conversation.data.channelId && conversation.data.messageId);
    assert.equal(handoff.data.spaceId, space._id);
    await db(async (connection) => {
      const objectId = (value) => new connection.base.Types.ObjectId(value);
      assert.equal(await connection.collection('notifications').countDocuments({ userId: objectId(a.userId) }), notifications.status === 200 ? 3 : 0);
      const message = await connection.collection('messages').findOne({ _id: objectId(conversation.data.messageId) });
      assert.equal(message.content.text, 'Vocle beta seed message — safe to delete.');
      assert.equal(String(message.channelId), conversation.data.channelId);
      const row = await connection.collection('handoffs').findOne({ _id: objectId(handoff.data.handoffId) });
      assert.equal(row.status, 'draft');
      assert.equal(row.patients[0].clinicalAlias, 'Demo patient (beta)');
    });
    const port = await freePort();
    const runtime = join(outputRoot, 'runtime', `support-disabled-${randomUUID()}`);
    const secondInbox = join(runtime, 'inbox');
    await mkdir(secondInbox, { recursive: true });
    let backend;
    try {
      backend = await startBackend(uri, port, runtime, secondInbox, { extraEnv: { NODE_ENV: 'production', ENABLE_DEV_TOOLS: 'false' } });
      const disabledRequest = createHttp(`http://127.0.0.1:${port}`);
      for (const endpoint of ['seed-notifications', 'seed-conversation', 'seed-handoff']) {
        const result = await disabledRequest(`/api/dev/${endpoint}`, { method: 'POST', token: a.token, expectedStatus: 403 });
        assert.equal(result.payload.success, false);
      }
    } finally {
      await stopChild(backend?.child);
      await rm(runtime, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    assert.equal(notifications.status, 200, 'Dev notification seeding must create three valid inbox records');
  },
}, {
  id: 'FR-SUP-05', module: 'SUP',
  run: async ({ identity, request, db, inbox, restartBackend }) => {
    const a = await identity('D');
    const capture = join(inbox, 'resend-capture.ndjson');
    const captureRows = async () => {
      try { return (await readFile(capture, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line)); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    };
    const rows = [];
    const sendTickets = async () => {
      const sent = [];
      for (const type of ['bug', 'feature', 'feedback']) {
        const title = `Synthetic ${type} <title>`;
        const description = `<b>Example & "quotes"</b>`;
        const body = { title, description };
        if (type === 'bug') body.steps = '<steps>';
        if (type === 'feature') body.context = '<context>';
        const { data } = await request(`/api/support/${type}`, {
          method: 'POST', token: a.token, body, expectedStatus: 201,
        });
        const row = await ticket(db, data.ticketId);
        assert.equal(String(row.userId), a.userId);
        assert.equal(row.type, type);
        assert.equal(row.title, title);
        assert.equal(row.description, description);
        rows.push(data.ticketId);
        sent.push({ id: data.ticketId, type, description });
      }
      return sent;
    };

    const mailEnv = {
      RESEND_API_KEY: 'synthetic-provider-key',
      SUPPORT_EMAIL_TO: 'team@example.invalid, triage@example.invalid',
      SUPPORT_EMAIL_FROM: 'Regression <regression@example.invalid>',
    };
    await restartBackend({ ...mailEnv, RESEND_API_KEY: '', SUPPORT_EMAIL_TO: '' });
    await sendTickets();
    assert.deepEqual(await captureRows(), []);
    await restartBackend(mailEnv);
    const configured = await sendTickets();
    await writeFile(join(inbox, 'resend-mode.json'), JSON.stringify({ mode: 'reject' }));
    const rejected = await sendTickets();
    await writeFile(join(inbox, 'resend-mode.json'), JSON.stringify({ mode: 'transport-error' }));
    const failed = await sendTickets();

    const calls = await captureRows();
    assert.equal(calls.length, 9);
    for (const [mode, tickets] of [['success', configured], ['reject', rejected], ['transport-error', failed]]) {
      for (const item of tickets) {
        const matches = calls.filter(({ body }) => body.text.includes(item.id));
        assert.equal(matches.length, 1);
        const [call] = matches;
        assert.equal(call.mode, mode);
        assert.equal(call.method, 'POST');
        assert.equal(call.body.from, mailEnv.SUPPORT_EMAIL_FROM);
        assert.deepEqual(call.body.to, ['team@example.invalid', 'triage@example.invalid']);
        assert.ok(call.body.text.includes(item.description));
        assert.ok(call.body.html.includes('&lt;b&gt;Example &amp; &quot;quotes&quot;&lt;/b&gt;'));
        assert.ok(call.body.html.includes('&lt;title&gt;'));
        assert.ok(!call.body.html.includes(item.description));
        if (item.type === 'bug') assert.ok(call.body.html.includes('&lt;steps&gt;'));
        if (item.type === 'feature') assert.ok(call.body.html.includes('&lt;context&gt;'));
        assert.ok(!JSON.stringify(call.body).includes(a.phone));
      }
    }
    await db(async (connection) => {
      const own = await connection.collection('supporttickets').find({
        userId: new connection.base.Types.ObjectId(a.userId),
      }).toArray();
      assert.equal(new Set(rows).size, 12);
      assert.deepEqual(own.map((row) => String(row._id)).sort(), rows.sort());
    });
  },
}, {
  id: 'FR-SUP-06', module: 'SUP', fakeClock: true,
  run: async ({ identity, request, db, inbox }) => {
    const setClock = (step, iso) => writeFile(join(inbox, 'clock-0' + step + '.json'), JSON.stringify({ iso }));
    await setClock(1, '2026-12-14T23:59:50.000Z');
    const [a, b] = await Promise.all([identity('A'), identity('B')]);
    const path = '/api/support/crash';
    const body = { message: 'Synthetic report: ' + 'M'.repeat(520), stack: '#0 synthetic\n'.repeat(500),
      screen: '/synthetic', platform: 'android', appVersion: '1.0.0+39' };
    const report = async (token, content, expectedStatus = 200) =>
      (await request(path, { method: 'POST', token, body: content, expectedStatus })).data;
    await report(null, body, 401);
    await report(a.token, {}, 400);
    const first = await report(a.token, body);
    assert.equal(first.count, 1);
    assert.deepEqual(await report(a.token, body), { ...first, count: 2 });
    const otherUser = await report(b.token, body);
    assert.equal(otherUser.count, 1);
    await setClock(2, '2026-12-15T00:00:01.000Z');
    const nextDay = await report(a.token, body);
    assert.equal(nextDay.count, 1);
    assert.equal(new Set([first.id, otherUser.id, nextDay.id]).size, 3);
    await db(async connection => {
      const crashes = connection.collection('clientcrashes');
      const stored = await crashes.find({}).toArray();
      assert.deepEqual(stored.map(row => [String(row.userId), row.day, row.count]).sort(), [
        [a.userId, '2026-12-14', 2], [a.userId, '2026-12-15', 1], [b.userId, '2026-12-14', 1],
      ].sort());
      for (const row of stored) {
        assert.equal(row.message.length, 500);
        assert.equal(row.stack.length, 4000);
        assert.equal(row.screen, '/synthetic');
      }
      const ttl = (await crashes.indexes()).find(index => index.key.createdAt === 1);
      assert.equal(ttl.expireAfterSeconds, 2592000);
    });
  },
}];

const selected = process.env.VOCLE_CASE_IDS?.split(',').filter(Boolean);
await runModule('support', selected ? cases.filter((item) => selected.includes(item.id)) : cases);
