// Device check for calls (beta 12-14): plays "Dr Asha" (caller) against the
// LOCAL backend while the emulator is signed in as Dr Bala.
//   node tests/device/call-peer.mjs setup         → creates both doctors + their chat
//   node tests/device/call-peer.mjs call [audio|video] [hangupAfterMs]
// The emulator answers / declines through its own UI. Never production
// (lib.mjs refuses railway.app).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, doctor, dmBetween, BASE, sleep } from '../api/lib.mjs';

const require = createRequire(import.meta.url);
const { io } = require('socket.io-client');

export const BALA_PHONE = '+919700000002';
const ASHA_PHONE = '+919700000001';
const CHAT_FILE = path.join(os.tmpdir(), 'vocle-call-chat.txt');
const [, , mode = 'setup', kind = 'audio', hangAfter = '20000'] = process.argv;

const asha = await doctor('Dr Asha', { phone: ASHA_PHONE });

if (mode === 'setup') {
  const bala = await doctor('Dr Bala', { phone: BALA_PHONE });
  const chatId = await dmBetween(asha, bala);
  fs.writeFileSync(CHAT_FILE, chatId);
  console.log('setup chat', chatId);
  process.exit(0);
}

// Bala is NOT logged in again here (that could end the emulator's session).
const channelId = fs.readFileSync(CHAT_FILE, 'utf8').trim();
const s = io(BASE, { transports: ['websocket'], auth: { token: asha.token }, forceNew: true });
await new Promise((r) => s.once('authenticated', r));
s.onAny((event, payload) => {
  if (event.startsWith('call:')) console.log('<-', event, JSON.stringify(payload).slice(0, 160));
});
const invite = await new Promise((r) => s.emit('call:invite', { channelId, kind }, r));
console.log('invite', JSON.stringify(invite));
if (!invite.ok) process.exit(1);
const end = Date.now() + Number(hangAfter);
let ended = false;
s.on('call:ended', () => { ended = true; });
while (!ended && Date.now() < end) await sleep(250);
if (!ended) {
  const r = await new Promise((res) => s.emit('call:end', { callId: invite.callId }, res));
  console.log('hung up', JSON.stringify(r));
  await sleep(1500);
}
s.close();
process.exit(0);
