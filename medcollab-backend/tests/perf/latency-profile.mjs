// Latency profile of the endpoints the app calls when it opens, with a
// realistic network delay between the API server and MongoDB.
//
// Local only: in-memory MongoDB behind a TCP proxy that delays every packet
// by DELAY ms each way (so a DB round trip costs 2 x DELAY), the real server
// in a child process, realistic seed data. Prints, per endpoint, the median
// server time and the number of DB commands it sent.
//
//   node tests/perf/latency-profile.mjs            # 115 ms each way = US West <-> Mumbai
//   PERF_DELAYS=115,30 node tests/perf/latency-profile.mjs
import net from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const { MongoMemoryServer } = require(path.join(backendDir, 'node_modules', 'mongodb-memory-server'));

const PORT = process.env.PERF_PORT || '5077';
process.env.VOCLE_API = `http://127.0.0.1:${PORT}`;
const { api, doctor, ward, dmBetween } = await import('../api/lib.mjs');

// ── delaying TCP proxy ────────────────────────────────────────────────────
const mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
const target = new URL(mongo.getUri());
let delay = 0;
let commands = 0;
let trace = null; // [{ t, conn, bytes }] while tracing one request
let connSeq = 0;
const later = (fn) => (delay ? setTimeout(fn, delay) : fn());
const proxy = net.createServer((client) => {
  const conn = ++connSeq;
  const upstream = net.connect(Number(target.port), target.hostname);
  client.on('data', (b) => {
    commands += 1;
    if (trace) trace.push({ t: Math.round(performance.now() - trace.t0), conn, bytes: b.length, cmd: String(b.subarray(21, 60)).replace(/[^a-zA-Z]+/g, ' ').trim().split(' ')[0] });
    later(() => upstream.write(b));
  });
  upstream.on('data', (b) => later(() => client.write(b)));
  const end = () => { client.destroy(); upstream.destroy(); };
  client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const proxyPort = proxy.address().port;

// ── the real server ───────────────────────────────────────────────────────
const server = spawn(process.execPath, ['src/server.js'], {
  cwd: backendDir,
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT,
    API_BASE_URL: `http://127.0.0.1:${PORT}`,
    MONGODB_URI: `mongodb://127.0.0.1:${proxyPort}/vocle-perf?directConnection=true`,
    JWT_SECRET: 'local-perf-access-secret-not-for-prod-0000000',
    JWT_REFRESH_SECRET: 'local-perf-refresh-secret-not-for-prod-000000',
    OTP_BYPASS: 'true',
    ALLOWED_ORIGINS: `http://localhost:${PORT}`,
    RATE_LIMIT_MAX_REQUESTS: '1000000',
    OTP_RATE_LIMIT_MAX: '1000000',
    LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const stop = async () => { server.kill(); proxy.close(); await mongo.stop(); };
for (let i = 0; ; i++) {
  try { if ((await fetch(`${process.env.VOCLE_API}/health`)).ok) break; } catch { /* starting */ }
  if (i > 120) { await stop(); throw new Error('server did not start'); }
  await new Promise((r) => setTimeout(r, 500));
}

// ── seed: a doctor with 6 DMs, 2 groups, 40 messages per chat, handoffs ───
const me = await doctor('Meera Iyer', { displayTitle: 'Dr' });
const peers = [];
for (const n of ['Arjun Rao', 'Bala Krishnan', 'Chitra Nair', 'Dev Shah', 'Esha Pillai', 'Farah Khan']) {
  peers.push(await doctor(n, { displayTitle: 'Dr' }));
}
const dms = [];
for (const p of peers) dms.push(await dmBetween(me, p));
const g1 = await ward(me, peers, 'Ward 5');
const g2 = await ward(peers[0], [me, peers[1], peers[2]], 'ICU');
const chats = [...dms, g1.general, g2.general];
for (const c of chats) {
  for (let i = 0; i < 40; i++) {
    const who = i % 2 ? me : peers[i % peers.length];
    await api(who.token, 'POST', `/api/channels/${c}/messages`, { type: 'text', content: { text: `Bed ${i} update: vitals stable, plan reviewed` } });
  }
}
for (let i = 0; i < 6; i++) {
  await api(peers[i % peers.length].token, 'POST', `/api/spaces/${g1.spaceId}/handoffs`, {
    toUserId: me.id, shift: 'night', summary: `Two admissions; bed ${i} needs review`,
    patients: [{ bedNumber: String(i), diagnosis: 'Post-op', status: 'monitoring', pendingTasks: ['Repeat Hb'] }],
  });
}

const chat = dms[0];
const endpoints = [
  ['GET', '/api/users/me'],
  ['GET', '/api/notifications'],
  ['GET', '/api/handoffs'],
  ['GET', '/api/channels/dm'],
  ['GET', '/api/spaces'],
  ['GET', '/api/message-requests'],
  ['GET', `/api/channels/${chat}`],
  ['GET', `/api/channels/${chat}/messages`],
  ['GET', `/api/channels/${chat}/members`],
  ['PUT', `/api/notifications/read-by-channel/${chat}`],
  ['POST', `/api/channels/${chat}/messages/read`],
  ['POST', `/api/channels/${chat}/messages`, { type: 'text', content: { text: 'Noted, will review' } }],
];

const delays = (process.env.PERF_DELAYS || '115').split(',').map(Number);
const results = {};
for (const d of delays) {
  delay = d;
  results[d] = {};
  for (const [m, p, body] of endpoints) {
    const times = [];
    let cmds = 0;
    for (let i = 0; i < 3; i++) {
      const c0 = commands;
      const t0 = performance.now();
      const r = await api(me.token, m, p, body);
      times.push(performance.now() - t0);
      cmds = commands - c0;
      if (r.status >= 400) times[times.length - 1] = NaN;
    }
    times.sort((a, b) => a - b);
    const key = `${m} ${p.replace(/[0-9a-f]{24}/g, ':id')}`;
    results[d][key] = { ms: Math.round(times[1]), dbCommands: cmds };
  }
}
if (process.env.PERF_TRACE) {
  // Timeline of DB commands for one call, at the first delay.
  delay = delays[0];
  const [m, p, body] = endpoints.find(([, path]) => path.includes(process.env.PERF_TRACE)) || endpoints[0];
  await api(me.token, m, p, body); // warm
  trace = []; trace.t0 = performance.now();
  const t0 = performance.now();
  await api(me.token, m, p, body);
  const total = Math.round(performance.now() - t0);
  console.log(`TRACE ${m} ${p} total=${total}ms`);
  for (const e of trace) console.log(`  +${String(e.t).padStart(5)}ms conn#${e.conn} ${e.cmd} (${e.bytes} B)`);
  trace = null;
}
console.log(JSON.stringify(results, null, 1));
await stop();
process.exit(0);
