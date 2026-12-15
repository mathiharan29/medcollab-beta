import assert from 'node:assert/strict';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+f6k8AAAAASUVORK5CYII=', 'base64');
export const pdf = Buffer.from('%PDF-1.4\n% Synthetic document\n');

export const makeWav = () => {
  const wav = Buffer.alloc(44 + 8000, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
};

export async function upload(request, token, name, mimeType, bytes, context = 'message', expectedStatus = 200, timeoutMs = 10000) {
  const formData = new FormData();
  formData.set('context', context);
  if (bytes !== null) formData.set('file', new Blob([bytes], { type: mimeType }), name);
  return request('/api/media/upload', { method: 'POST', token, formData, expectedStatus, timeoutMs });
}

export async function download(url, origin, token, expectedStatus = 200) {
  const parsed = new URL(url);
  assert.equal(parsed.origin, origin, 'Media URL must remain on disposable loopback backend');
  const response = await fetch(parsed, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, expectedStatus);
  return Buffer.from(await response.arrayBuffer());
}
