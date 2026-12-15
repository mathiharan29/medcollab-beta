import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { backendRoot, outputRoot, runId } from '../src/config.mjs';
import { startMongo, databaseUri, inspectDatabase, backendRequire } from '../src/db.mjs';
import { startBackend, stopChild } from '../src/runner.mjs';
import { createHttp } from '../src/http.mjs';
import { capturedOtp } from '../src/fixtures.mjs';
import { connectSocket } from '../src/socket.mjs';
import { deviceExecutionCases as deviceCases, devicePackage, emulatorSerial, resumedActivityState as resumed, activityLifecycleStates, notificationShadeAction } from './device-contracts.mjs';
import { voiceAudioControls } from './voice-audio.mjs';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function observe(read, accept, reason, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (accept(value)) return value;
    await pause(100); // Bounded read observation, never a mutation retry.
  } while (Date.now() < end);
  throw new Error(`Timed out observing ${reason}`);
}
async function listen(server) {
  // Bind all interfaces so the Android emulator's 10.0.2.2 alias can reach the
  // host control/API ports on Windows WHPX (127.0.0.1-only has been flaky).
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '0.0.0.0', resolve));
  return server.address().port;
}
const redact = (value) => String(value).replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]');

// Complete synthetic PDF with valid byte offsets, for native reader checks.
function syntheticPdf() {
  const stream = 'BT /F1 18 Tf 30 120 Td (Synthetic Vocle document) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let text = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

function syntheticPng() {
  const chunk = (tag, bytes) => {
    const data = Buffer.concat([Buffer.from(tag), bytes]);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const output = Buffer.alloc(bytes.length + 12);
    output.writeUInt32BE(bytes.length); data.copy(output, 4);
    output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, bytes.length + 8);
    return output;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4);
  header[8] = 8; header[9] = 6; // One RGBA pixel, no interlace.
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 0, 112, 255, 255]))), chunk('IEND', Buffer.alloc(0))]);
}

/** Minimal ftyp+mdat MP4 for upload/opener fixtures when screenrecord is unavailable. */
function syntheticMp4() {
  const ftyp = Buffer.from([
    0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0, 0, 0, 1, 0x69, 0x73, 0x6f, 0x6d, 0x61, 0x76, 0x63, 0x31,
  ]);
  const mdat = Buffer.from([0, 0, 0, 8, 0x6d, 0x64, 0x61, 0x74]);
  return Buffer.concat([ftyp, mdat]);
}

export async function startDeviceServer({ adb, serial, caseId }) {
  emulatorSerial(serial);
  const runtime = join(outputRoot, 'runtime', `device-${caseId.toLowerCase()}-${runId}`);
  const inbox = join(runtime, 'inbox');
  await mkdir(inbox, { recursive: true });
  const controlRecords = [], checkpoints = [], results = [], requests = [];
  let mongo, backend, gateway, controlServer, senderSocket;
  let outage = false, logoutFailure = false, logoutFaults = 0, digitalDmFailure = false;
  let ackListening = false; const ackEvents = [];
  const sockets = new Set();
  const native = async (...args) => {
    const result = await promisify(execFile)(adb, ['-s', serial, ...args],
      { cwd: runtime, encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return result.stdout.trim();
  };
  const foreground = () => native('shell', 'dumpsys', 'activity', 'activities');
  const activity = `${devicePackage}/com.example.medcollab_app.MainActivity`;
  const backgroundApp = async () => {
    await native('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await observe(foreground, (text) => resumed(text).length > 0 && !resumed(text).includes(devicePackage), 'native background');
    await observe(foreground, (text) => activityLifecycleStates(text, devicePackage).includes('STOPPED'), 'test activity onStop completion');
  };
  const resumeApp = async () => {
    await native('shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-f', '0x20000000', '-n', activity);
    await observe(foreground, (text) => resumed(text).includes(devicePackage), 'native foreground');
  };
  const callPilot = caseId === 'PILOT-CALL-NOTIFICATION';
  const pilotSigningKey = callPilot ? randomBytes(32).toString('hex') : undefined;
  let pilotCallId, interruptedDeclinePath;
  const voice = await voiceAudioControls(caseId, serial, () => native('shell', 'getprop', 'ro.build.fingerprint'));
  const assistant = Boolean(voice || deviceCases[caseId].transcript);
  const digital = voice?.digitalAttempts;
  let seededActorAlerts = [];
  let uri, fixture;
  let cleaned = false;
  const db = (action) => inspectDatabase(backendRoot, uri, action);
  const close = async () => {
    if (cleaned) return { status: 'PASS' };
    cleaned = true;
    senderSocket?.disconnect();
    for (const socket of sockets) socket.destroy();
    await Promise.all([gateway, controlServer].filter(Boolean).map((server) => new Promise((resolve) => server.close(resolve))));
    try { await native('reverse', '--remove-all'); } catch { /* reverse table cleared best-effort */ }
    await stopChild(backend?.child);
    if (backend) await writeFile(join(outputRoot, `backend-device-${caseId}.log`), redact(backend.logs()));
    await mongo?.server.stop();
    await rm(runtime, { recursive: true, force: true });
    return { status: 'PASS', backendStopped: true, mongoStopped: true, controlServerStopped: true, runtimeRemoved: true };
  };
  try {
    mongo = await startMongo(backendRoot, join(outputRoot, 'mongo-binaries'));
    const databaseCase = callPilot ? 'call_pilot' : caseId.toLowerCase().replaceAll('-', '_');
    uri = databaseUri(mongo.uri, `device_${databaseCase}`, runId);
    const reserved = createServer();
    const backendPort = await listen(reserved);
    await new Promise((resolve) => reserved.close(resolve));
    gateway = createServer((req, res) => {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      const record = { method: req.method, pathname };
      requests.push(record);
      if (req.method === 'POST' && pathname === interruptedDeclinePath) {
        record.status = 503;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Synthetic call decline outage' }));
        return;
      }
      if (digitalDmFailure && req.method === 'POST' && pathname === '/api/channels/dm') {
        record.status = 503;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Synthetic DM backend outage' }));
        return;
      }
      if (outage || logoutFailure && pathname === '/api/auth/logout') {
        if (pathname === '/api/auth/logout') logoutFaults++;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Synthetic local transport outage' }));
        return;
      }
      const upstream = httpRequest({ hostname: '127.0.0.1', port: backendPort, method: req.method, path: req.url, headers: req.headers }, (response) => {
        if (digital || callPilot) record.status = response.statusCode;
        res.writeHead(response.statusCode, response.headers); response.pipe(res);
      });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(upstream);
    });
    gateway.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } });
      socket.once('close', () => sockets.delete(socket));
    });
    // Emulator adb-reverse flaps must not kill the Node lane mid-case (ECONNRESET).
    gateway.on('clientError', (error, socket) => {
      try { socket.destroy(); } catch { /* ignore */ }
    });
    // Socket.IO websocket upgrade forwards only to the disposable backend.
    gateway.on('upgrade', (req, socket, head) => {
      if (outage) return socket.destroy();
      const proxy = httpRequest({ hostname: '127.0.0.1', port: backendPort, path: req.url, headers: req.headers });
      proxy.on('upgrade', (response, upstreamSocket, upstreamHead) => {
        socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n${Object.entries(response.headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')}\r\n`);
        if (upstreamHead.length) socket.write(upstreamHead);
        if (head.length) upstreamSocket.write(head);
        sockets.add(upstreamSocket); upstreamSocket.once('close', () => sockets.delete(upstreamSocket));
        socket.pipe(upstreamSocket); upstreamSocket.pipe(socket);
        socket.once('close', () => upstreamSocket.destroy());
        upstreamSocket.once('error', () => socket.destroy());
      });
      proxy.on('error', () => socket.destroy()); proxy.end();
    });
    const apiPort = await listen(gateway);
    // WHPX/Windows emulators often cannot reach host 10.0.2.2. Prefer adb
    // reverse so the app talks to 127.0.0.1 inside the guest.
    await native('reverse', `tcp:${apiPort}`, `tcp:${apiPort}`);
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    backend = await startBackend(uri, backendPort, runtime, inbox, {
      extraEnv: { API_BASE_URL: apiOrigin, ...(callPilot ? { JWT_SECRET: pilotSigningKey } : {}) },
    });
    const request = createHttp(`http://127.0.0.1:${backendPort}`);
    const people = {};
    const voiceNames = { A: 'Dr Runner', B: voice?.digitalRecognition ? 'Dr Alex' : 'Dr Bala',
      C: 'Dr Priya', D: 'Dr Asha Rao', E: 'Dr Asha Rao', F: 'Dr Bela', G: 'Dr Alex',
      H: 'Dr Morgan', W: 'Dr Wyatt', T: 'Dr Taylor', Y: 'Dr Jordan Lee', Z: 'Dr Jordan Lee' };
    const labels = ['A', 'B', 'C'];
    if (caseId === 'FR-AST-31') labels.push('F');
    if (caseId === 'FR-AST-33') labels.push('D', 'E');
    if (digital) {
      for (const label of new Set(digital.flatMap(entry => [entry.target, ...(entry.choices ?? [])]))) {
        if (voiceNames[label] && !labels.includes(label)) labels.push(label);
      }
      if (deviceCases[caseId].audio === 'noise') {
        // Put likely G/B/F/C/H confusions in the real directory even
        // when a smoke profile does not contain their intended commands.
        for (const label of ['G', 'F', 'H']) if (!labels.includes(label)) labels.push(label);
      }
    }
    for (const [index, label] of labels.entries()) {
      const phone = `+919990001${String(index + 1).padStart(3, '0')}`;
      await request('/api/auth/request-otp', { method: 'POST', body: { phone } });
      const login = await request('/api/auth/verify-otp', { method: 'POST', body: { phone, otp: await capturedOtp(inbox, phone) } });
      const name = assistant ? voiceNames[label] : `Dr Synthetic Device ${label}`;
      const speciality = ['D', 'Y'].includes(label) ? 'Cardiology'
        : ['E', 'Z'].includes(label) ? 'Nephrology' : 'Synthetic Medicine';
      const profile = await request('/api/users/me', { method: 'PUT', token: login.data.accessToken,
        body: { name, institution: 'Vocle Synthetic Institute', speciality } });
      assert.equal(profile.data.user.name, name);
      people[label] = { phone, userId: profile.data.user._id, token: login.data.accessToken, refreshToken: login.data.refreshToken };
    }
    const created = await request('/api/spaces', { method: 'POST', token: people.A.token,
      body: { name: digital?.some(entry => entry.action === 'channel') ? 'Cedar Ward' : 'Synthetic Device Space',
        type: 'department' }, expectedStatus: 201 });
    const spaceId = created.data.space._id;
    for (const label of assistant ? labels.slice(1).filter(label => label !== 'T') : ['B']) {
      await request('/api/spaces/join', { method: 'POST', token: people[label].token, body: { inviteCode: created.data.space.inviteCode } });
    }
    const channelId = created.data.channels.find((item) => item.name === 'general')._id;
    const other = await request(`/api/spaces/${spaceId}/channels`, { method: 'POST', token: people.A.token,
      body: { name: 'synthetic-device-other' }, expectedStatus: 201 });
    const invites = [];
    if (caseId === 'FR-LINK-04') {
      for (let index = 0; index < 5; index++) {
        const made = await request('/api/spaces', { method: 'POST', token: people.A.token,
          body: { name: `Synthetic Device Invite ${index}`, type: 'department' }, expectedStatus: 201 });
        invites.push({ spaceId: made.data.space._id, code: made.data.space.inviteCode, name: made.data.space.name });
      }
      await db(async (connection) => connection.collection('spaces').updateOne({ _id: new connection.base.Types.ObjectId(invites[4].spaceId) },
        { $set: { 'settings.requireApproval': true } })); // Explicit approval prerequisite.
    }
    let handoffId;
    if (caseId === 'FR-JRN-06' || caseId === 'FR-HOF-24') {
      const made = await request('/api/handoffs', { method: 'POST', token: people.A.token,
        body: { spaceId, channelId, toUserId: people.B.userId, shiftDate: '2035-01-15T00:00:00.000Z', shiftType: 'night',
          shiftSummary: 'Synthetic device handoff', patients: [{ bedNumber: 'D-01', clinicalAlias: 'Synthetic device patient', pendingTasks: ['Synthetic follow-up'] }] }, expectedStatus: 201 });
      handoffId = made.data.handoff._id;
      await request(`/api/handoffs/${handoffId}/submit`, { method: 'POST', token: people.A.token });
      senderSocket = await connectSocket(backendRoot, `http://127.0.0.1:${backendPort}`, people.A.token);
      senderSocket.on('handoff_acknowledged', (payload) => { if (ackListening && payload?.handoffId === handoffId) ackEvents.push(payload.handoffId); });
    }
    const voiceDms = {};
    const dmLabels = assistant ? labels.filter(label => !['A', 'C', 'W'].includes(label))
      : caseId === 'FR-VCE-14' || callPilot ? ['B'] : [];
    for (const label of dmLabels) {
      const consent = await request('/api/message-requests', {
        method: 'POST', token: people.A.token, body: { toUserId: people[label].userId }, expectedStatus: 201,
      });
      await request(`/api/message-requests/${consent.data.request.id}/accept`, { method: 'POST', token: people[label].token });
      const direct = await request('/api/channels/dm', {
        method: 'POST', token: people.A.token, body: { userId: people[label].userId },
      });
      voiceDms[label] = direct.data.channel._id;
    }
    const voiceDmId = voiceDms.B;
    const pilotCallState = async () =>
      (await request(`/api/calls/${pilotCallId}`, { token: people.A.token })).data.call;
    const cancelPilotCall = async () => {
      const ended = await senderSocket.timeout(5000).emitWithAck('call:cancel', { callId: pilotCallId });
      assert.equal(ended.ok, true, 'The disposable backend accepts cancellation from the caller');
      const recorded = await pilotCallState();
      assert.equal(recorded.status, 'missed');
      assert.equal(recorded.live, false);
    };
    const keyguardState = async () => {
      const policy = await native('shell', 'dumpsys', 'window', 'policy');
      return {
        showing: /\bmIsShowing=true\b/.test(policy),
        occluded: /\bmKeyguardOccluded=true\b/.test(policy),
      };
    };
    const voiceDmText = caseId === 'FR-VCE-14' ? 'Synthetic text beside a Needl Voice clip' : undefined;
    if (voiceDmText) {
      await request(`/api/channels/${voiceDmId}/messages`, {
        method: 'POST', token: people.B.token, body: { content: { text: voiceDmText } }, expectedStatus: 201,
      });
    }
    let voiceNeedlId;
    if (digital?.some(entry => entry.action === 'needl')) {
      const made = await request('/api/channels/group-dm', { method: 'POST', token: people.A.token,
        body: { userIds: [people.B.userId, people.G.userId] } });
      voiceNeedlId = made.data.channel._id;
      await request(`/api/channels/${voiceNeedlId}`, { method: 'PUT', token: people.A.token,
        body: { name: 'Nurse Station' } });
    }
    fixture = { voiceDmId, voiceDmText, voiceDms, ...people, spaceId, channelId, otherChannelId: other.data.channel._id,
      invites: invites.slice(0, 4), pendingInvite: invites[4], handoffId, voiceNeedlId };
    const oid = (connection, value) => new connection.base.Types.ObjectId(value);
    if (digital) {
      // Consent and Needl seeding can create notifications for the actor.
      // Start voice attempts with a read inbox, then seed the alert test's
      // own unread rows. Opening a seeded chat has no unread fixture to clear.
      await db(connection => connection.collection('notifications').updateMany(
        { userId: oid(connection, people.A.userId), read: false }, { $set: { read: true, readAt: new Date() } }));
    }
    if (digital?.some(entry => entry.action === 'alerts')) {
      await db(async connection => {
        const rows = ['A', 'A', 'G'].map((label, index) => ({
          userId: oid(connection, people[label].userId), type: 'mention', title: `Synthetic alert ${index + 1}`,
          body: 'Synthetic voice regression alert', read: false, createdAt: new Date(), updatedAt: new Date(),
        }));
        const inserted = await connection.collection('notifications').insertMany(rows);
        seededActorAlerts = [inserted.insertedIds[0], inserted.insertedIds[1]];
      });
    }
    const membership = async (space, label) => db(async (connection) => {
      assert.ok(Object.values(fixture.invites).some((row) => row.spaceId === space) || fixture.pendingInvite?.spaceId === space);
      assert.ok(people[label]);
      const row = await connection.collection('spaces').findOne({ _id: oid(connection, space) });
      return { member: row.members.some((member) => String(member.userId) === people[label].userId),
        pendingCount: row.pendingRequests.filter((member) => String(member.userId) === people[label].userId).length };
    });
    const messages = (channel) => db(async (connection) => {
      assert.ok([channelId, fixture.otherChannelId, voiceDmId].filter(Boolean).includes(channel));
      return connection.collection('messages').find({ channelId: oid(connection, channel) }).toArray();
    });
    const tokenState = (label, token) => db(async (connection) => {
      assert.ok(people[label]); assert.match(token, /^synthetic-device-/);
      const person = await connection.collection('users').findOne({ _id: oid(connection, people[label].userId) });
      return { present: person.fcmTokens.includes(token) };
    });
    const handoffState = () => db(async (connection) => ({
      handoff: await connection.collection('handoffs').findOne({ _id: oid(connection, handoffId) }),
      acknowledgeRequests: requests.filter((row) => row.method === 'POST' && row.pathname === `/api/handoffs/${handoffId}/acknowledge`).length,
      senderNotificationCount: await connection.collection('notifications').countDocuments({ userId: oid(connection, people.A.userId), referenceId: oid(connection, handoffId), type: 'handoff_acknowledged' }),
      senderEventHandoffIds: ackEvents,
    }));
    const voiceState = () => db(async (connection) => ({
      drafts: (await connection.collection('handoffs').find({ fromUserId: oid(connection, people.A.userId) }).toArray())
        .map(row => ({ id: String(row._id), toUserId: String(row.toUserId), channelId: String(row.channelId),
          spaceId: String(row.spaceId), status: row.status, shiftType: row.shiftType, summary: row.shiftSummary,
          beds: row.patients.map(patient => patient.bedNumber), aliases: row.patients.map(patient => patient.clinicalAlias) }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      notifications: await connection.collection('notifications').countDocuments(),
      messages: await connection.collection('messages').countDocuments(),
      dmOpens: requests.filter(row => row.method === 'POST' && row.pathname === '/api/channels/dm').length,
      submits: requests.filter(row => row.method === 'POST' && /^\/api\/handoffs\/[^/]+\/submit$/.test(row.pathname)).length,
      ...(digital ? {
        availability: (await connection.collection('users').findOne({ _id: oid(connection, people.A.userId) })).availability.status,
        actorUnread: await connection.collection('notifications').countDocuments({ userId: oid(connection, people.A.userId), read: false }),
        otherUnread: await connection.collection('notifications').countDocuments({ userId: { $ne: oid(connection, people.A.userId) }, read: false }),
        sent: (await connection.collection('messages')
          .find({ senderId: oid(connection, people.A.userId), type: 'text' }).sort({ _id: 1 }).toArray())
          .map(message => ({ id: String(message._id), channelId: String(message.channelId), text: message.content.text })),
      } : {}),
    }));
    controlServer = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method !== 'POST' || req.headers['x-vocle-run'] !== runId) { res.writeHead(403); res.end('{}'); return; }
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new Error('Control payload too large'); chunks.push(chunk); }
        const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        const action = req.url.replace('/control/', '');
        let answer;
        switch (action) {
          case 'fixture': {
            // Access JWTs are 15m; cold assembleDebug can exceed that before the
            // app first reads fixtures. Refresh at fetch time so installSession
            // always seeds a live access token (FR-MED-08).
            for (const label of ['A', 'B', 'C']) {
              const person = people[label];
              const refreshed = await request('/api/auth/refresh', {
                method: 'POST',
                body: { refreshToken: person.refreshToken },
              });
              person.token = refreshed.data.accessToken;
            }
            fixture = { ...fixture, A: people.A, B: people.B, C: people.C };
            answer = fixture;
            break;
          }
          case 'otp': assert.ok(people[input.label]); answer = { otp: await capturedOtp(inbox, people[input.label].phone) }; break;
          case 'assistant-samples':
            assert.ok(voice); answer = { samples: voice.samples, repetitions: voice.repetitions }; break;
          case 'assistant-audio':
            assert.ok(voice); answer = await voice.replay(input.sample, { probe: input.probe === true }); break;
          case 'assistant-file':
            assert.ok(voice); answer = await voice.file(); break;
          case 'assistant-digital':
            assert.ok(digital); answer = { attempts: digital }; break;
          case 'assistant-alerts-reset':
            assert.equal(seededActorAlerts.length, 2);
            await db(connection => connection.collection('notifications').updateMany(
              { _id: { $in: seededActorAlerts } }, { $set: { read: false, readAt: null } }));
            answer = { reset: true }; break;
          case 'assistant-dm-failure':
            assert.ok(digital?.some(entry => entry.action === 'unavailable'));
            digitalDmFailure = input.enabled === true;
            answer = { enabled: digitalDmFailure }; break;
          case 'assistant-dm-response':
            assert.ok(digital);
            answer = { code: requests.findLast(row => row.method === 'POST' && row.pathname === '/api/channels/dm')?.status };
            break;
          case 'assistant-screenshot': {
            assert.ok(voice?.digitalRecognition || digital);
            assert.ok(input.sample === voice?.digitalRecognition?.sample ||
              digital?.some(entry => entry.sample === input.sample && entry.attempt === input.attempt));
            assert.ok(Number.isInteger(input.attempt) && input.attempt >= 1 && input.attempt <= 5);
            const directory = join(outputRoot, 'screenshots');
            const { stdout } = await promisify(execFile)(adb, ['-s', serial, 'exec-out', 'screencap', '-p'],
              { cwd: runtime, encoding: 'buffer', timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
            assert.equal(stdout.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
            await mkdir(directory, { recursive: true });
            const file = `${caseId}-${input.sample}-${input.attempt}.png`;
            await writeFile(join(directory, file), stdout);
            answer = { file }; break;
          }
          case 'assistant-state':
            assert.ok(assistant); answer = await voiceState(); break;
          case 'result':
            assert.equal(input.id, caseId); assert.equal(input.runId, runId);
            assert.equal(input.phase, deviceCases[caseId].phases.at(-1));
            assert.equal(input.executed, true);
            assert.ok(['PASS', 'FAIL', 'ERROR', 'NEEDS_DECISION'].includes(input.status));
            input.error = input.error ? redact(input.error) : undefined;
            results.push(input); answer = { saved: true }; break;
          case 'checkpoint': assert.equal(input.runId, runId); checkpoints.push(input); answer = { saved: true }; break;
          case 'checkpoints': answer = { checkpoints }; break;
          case 'messages': answer = { messages: await messages(input.channelId) }; break;
          case 'await-message': {
            const rows = await observe(() => messages(input.channelId), (rows) => rows.some((row) => row.content.text === input.text), 'committed draft');
            const matching = rows.filter((row) => row.content.text === input.text); assert.equal(matching.length, 1);
            answer = { messageId: String(matching[0]._id) }; break;
          }
          case 'peer-message': {
            assert.ok([channelId, fixture.otherChannelId].includes(input.channelId));
            const reply = await request(`/api/channels/${input.channelId}/messages`, { method: 'POST', token: people.B.token,
              body: { content: { text: input.text } }, expectedStatus: 201 });
            answer = { messageId: reply.data.message._id }; break;
          }
          case 'outage': outage = input.enabled === true; if (outage) for (const socket of sockets) socket.destroy(); answer = { enabled: outage }; break;
          case 'logout-failure': logoutFailure = input.enabled === true; answer = { enabled: logoutFailure, injectedRequests: logoutFaults }; break;
          case 'background-resume': {
            await backgroundApp();
            if (input.recoverTransport === true) outage = false;
            await resumeApp();
            answer = { backgroundObserved: true, stoppedObserved: true, foregroundObserved: true, transportOutageInjection: 'local HTTP/Socket.IO gateway' }; break;
          }
          case 'pilot-call-invite': {
            assert.ok(callPilot);
            if (pilotCallId) {
              const previous = await request(`/api/calls/${pilotCallId}`, { token: people.A.token });
              assert.equal(previous.data.call.live, false, 'Previous pilot call must finish before redial');
            }
            senderSocket ??= await connectSocket(backendRoot, `http://127.0.0.1:${backendPort}`, people.B.token);
            const invitation = await senderSocket.timeout(5000).emitWithAck('call:invite', { channelId: voiceDmId, kind: 'audio' });
            assert.equal(invitation.ok, true, 'The disposable backend accepts the eligible peer invitation');
            assert.match(invitation.callId, /^[a-f0-9]{24}$/);
            pilotCallId = invitation.callId;
            answer = { callId: pilotCallId, channelId: voiceDmId, expiresAt: Date.now() + invitation.ringMs };
            break;
          }
          case 'pilot-call-background':
            assert.ok(callPilot && pilotCallId);
            await backgroundApp();
            answer = { backgroundObserved: true };
            break;
          case 'pilot-call-cancel': {
            assert.ok(callPilot && pilotCallId);
            await cancelPilotCall();
            answer = { callId: pilotCallId };
            break;
          }
          case 'pilot-call-cancel-on-lock-screen': {
            assert.ok(callPilot && pilotCallId);
            const original = await native('shell', 'locksettings', 'get-disabled');
            assert.ok(['true', 'false'].includes(original), 'Expected a known emulator lock-screen setting');
            try {
              if (original === 'true') await native('shell', 'locksettings', 'set-disabled', 'false');
              await native('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
              await observe(keyguardState, state => state.showing, 'Android keyguard showing');
              await native('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
              await observe(keyguardState, state => state.showing && state.occluded, 'the ringing call over keyguard');
              await cancelPilotCall();
              await observe(keyguardState, state => state.showing && !state.occluded, 'unobstructed keyguard after cancellation');
            } finally {
              if (original === 'true') await native('shell', 'locksettings', 'set-disabled', 'true');
              await native('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
              await native('shell', 'wm', 'dismiss-keyguard');
              await observe(keyguardState, state => !state.showing, 'restored unlocked test device');
              assert.equal(await native('shell', 'locksettings', 'get-disabled'), original);
            }
            answer = { callId: pilotCallId, keyguardReturned: true };
            break;
          }
          case 'pilot-call-decline-from-shade': {
            assert.ok(callPilot && pilotCallId);
            assert.ok(['normal', 'expired', 'interrupted'].includes(input.mode));
            const path = `/api/calls/${pilotCallId}`;
            const declinePath = `${path}/decline`;
            const requestStart = requests.length;
            const actionStatuses = () => requests.slice(requestStart)
              .filter(row => row.method === 'POST' && row.pathname === declinePath)
              .map(row => row.status);
            const dumpPath = `/data/local/tmp/vocle-shade-${runId}.xml`;
            if (input.mode === 'interrupted') interruptedDeclinePath = declinePath;
            try {
              await native('shell', 'cmd', 'statusbar', 'expand-notifications');
              await native('shell', 'uiautomator', 'dump', '--compressed', dumpPath);
              const hierarchy = await native('shell', 'cat', dumpPath);
              const point = notificationShadeAction(hierarchy, 'Decline');
              await native('shell', 'input', 'tap', ...point);
              if (input.mode === 'interrupted') {
                await observe(actionStatuses, statuses => statuses.includes(503), 'the scoped REST decline outage', 10000);
                assert.deepEqual(actionStatuses(), [503]);
                const call = await pilotCallState();
                assert.equal(call.status, 'ringing');
                assert.equal(call.live, true);
              } else {
                await observe(async () => {
                  const state = await pilotCallState();
                  return state.status === 'declined' && !state.live && actionStatuses().includes(200);
                }, Boolean, 'native shade decline reaches the backend', 10000);
                assert.deepEqual(actionStatuses(), input.mode === 'expired' ? [401, 200] : [200]);
                if (input.mode === 'expired') {
                  const authSequence = requests.slice(requestStart)
                    .filter(row => row.method === 'POST' && [declinePath, '/api/auth/refresh'].includes(row.pathname))
                    .map(row => [row.pathname, row.status]);
                  assert.deepEqual(authSequence, [[declinePath, 401], ['/api/auth/refresh', 200], [declinePath, 200]]);
                }
              }
            } finally {
              interruptedDeclinePath = undefined;
              await native('shell', 'rm', '-f', dumpPath);
              await native('shell', 'cmd', 'statusbar', 'collapse');
            }
            answer = { callId: pilotCallId };
            break;
          }
          case 'pilot-call-expired-access': {
            assert.ok(callPilot && pilotCallId);
            const jwt = backendRequire(backendRoot)('jsonwebtoken');
            answer = { accessToken: jwt.sign({ userId: people.A.userId }, pilotSigningKey, { expiresIn: -60 }) };
            break;
          }
          case 'pilot-call-await-declined': {
            assert.ok(callPilot && pilotCallId);
            const call = await observe(pilotCallState,
              state => state.status === 'declined' && !state.live, 'the in-app decline clears the live call', 10000);
            answer = { callId: call.callId };
            break;
          }
          case 'pilot-call-resume':
            assert.ok(callPilot && pilotCallId);
            await resumeApp();
            answer = { foregroundObserved: true };
            break;
          case 'camera-permission': case 'notification-permission': case 'microphone-permission': {
            const permission = {
              'camera-permission': 'android.permission.CAMERA',
              'notification-permission': 'android.permission.POST_NOTIFICATIONS',
              'microphone-permission': 'android.permission.RECORD_AUDIO',
            }[action];
            await native('shell', 'pm', 'clear-permission-flags', devicePackage, permission, 'user-fixed');
            await native('shell', 'pm', input.granted ? 'grant' : 'revoke', devicePackage, permission);
            if (!input.granted) await native('shell', 'pm', 'set-permission-flags', devicePackage, permission, 'user-fixed');
            const state = await native('shell', 'dumpsys', 'package', devicePackage);
            assert.ok(state.includes(`${permission}: granted=${Boolean(input.granted)}`), 'Native permission transition did not take effect');
            answer = { granted: Boolean(input.granted) }; break;
          }
          case 'camera-permission-state': answer = { granted: (await native('shell', 'dumpsys', 'package', devicePackage)).includes('android.permission.CAMERA: granted=true') }; break;
          case 'token-state': answer = await tokenState(input.label, input.token); break;
          case 'await-token': answer = await observe(() => tokenState(input.label, input.token), (row) => row.present, 'token registration'); break;
          case 'membership': answer = await membership(input.spaceId, input.label); break;
          case 'await-pending': answer = await observe(() => membership(input.spaceId, input.label), (row) => row.pendingCount > 0, 'pending join'); break;
          case 'handoff-voice-received': {
            const read = async () => (await request(`/api/handoffs/${handoffId}`, { token: people.B.token })).data.handoff;
            const row = await observe(read, handoff => Boolean(handoff.voiceNote && handoff.patients[0]?.voiceNote),
              'receiver can read shift and patient voice notes');
            answer = { shift: row.voiceNote, patient: row.patients[0].voiceNote };
            break;
          }
          case 'voice-dm-received': {
            assert.ok(voiceDmId, 'Expected a dedicated voice DM');
            // Needl Voice clips live in the voice space (`?mode=voice`), not
            // the text chat history (beta 11-18).
            const read = async () => (await request(`/api/channels/${voiceDmId}/messages?mode=voice`, {
              token: people.B.token,
            })).data.messages.filter(message => message.type === 'audio');
            const clips = await observe(read, rows => rows.some(message =>
              ['done', 'unavailable'].includes(message.content.transcriptStatus)), 'recipient voice history and terminal transcript status');
            assert.equal(clips.length, 1);
            for (const participant of [people.A, people.B]) {
              const textHistory = (await request(`/api/channels/${voiceDmId}/messages`, {
                token: participant.token,
              })).data.messages;
              assert.ok(textHistory.some(message => message.content?.text === voiceDmText), 'The normal DM has the known text fixture');
              assert.ok(textHistory.every(message => message._id !== clips[0]._id), 'The voice-mode clip stays out of normal DM history');
            }
            answer = { message: clips[0] };
            break;
          }
          case 'media-counts': answer = { uploadRequests: requests.filter((row) => row.method === 'POST' && row.pathname === '/api/media/upload').length, messageCount: (await messages(input.channelId)).length }; break;
          case 'media-fixtures': {
            // Prefer a real emulator capture; headless WHPX builds often reject
            // screenrecord, so fall back to a tiny but structurally valid MP4.
            const mp4Path = join(runtime, 'synthetic.mp4');
            const deviceVideo = `/data/local/tmp/vocle_regression_${runId}.mp4`;
            try {
              await native('shell', 'screenrecord', '--time-limit', '1', deviceVideo);
              await native('pull', deviceVideo, mp4Path);
              await native('shell', 'rm', deviceVideo);
            } catch {
              await writeFile(mp4Path, syntheticMp4());
            }
            answer = { pdf: syntheticPdf().toString('base64'),
              png: syntheticPng().toString('base64'),
              mp4: (await readFile(mp4Path)).toString('base64') }; break;
          }
          case 'observe-opener': {
            const detail = await observe(foreground, (text) => resumed(text).length > 0 &&
              !resumed(text).includes(devicePackage) && /content:\/\/com\.vocle\.regression/.test(text), 'external local document activity');
            await native('shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-f', '0x20000000', '-n', activity);
            answer = { externalActivityObserved: true, localUriObserved: true,
              activity: resumed(detail).trim() }; break;
          }
          case 'handoff-state': answer = await handoffState(); break;
          case 'listen-ack': ackListening = true; answer = { listening: true }; break;
          case 'await-ack': answer = await observe(handoffState, (row) => row.handoff.status === 'acknowledged' && row.senderNotificationCount > 0 && row.senderEventHandoffIds.length > 0, 'handoff sender convergence'); break;
          case 'sender-handoff': answer = (await request(`/api/handoffs/${handoffId}`, { token: people.A.token })).data; break;
          default: throw new Error('Unknown local control action');
        }
        // Never record fixture tokens, OTP values, or control authentication.
        controlRecords.push({ action, at: new Date().toISOString() });
        res.end(JSON.stringify(answer));
      } catch (error) {
        const action = req.url.replace('/control/', '');
        const applicationObservation = ['await-message', 'await-token', 'await-ack', 'await-pending', 'voice-dm-received', 'handoff-voice-received'].includes(action) &&
          !/^Mongo/.test(error.name) || error.name === 'HttpContractError';
        res.end(JSON.stringify({ status: applicationObservation ? 'FAIL' : 'ERROR', error: redact(error.message) }));
      }
    });
    const controlPort = await listen(controlServer);
    await native('reverse', `tcp:${controlPort}`, `tcp:${controlPort}`);
    return { apiOrigin, controlOrigin: `http://127.0.0.1:${controlPort}`, results, checkpoints, controlRecords, requests,
      close, runId, forceStop: () => native('shell', 'am', 'force-stop', devicePackage) };
  } catch (error) { error.deviceCleanup = await close(); throw error; }
}
