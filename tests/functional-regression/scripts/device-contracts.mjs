import assert from 'node:assert/strict';

export const deviceCases = Object.freeze({
  'FR-AST-31': { file: 'voice_assistant_test.dart', phases: ['assistant-chat'], audio: 'live' },
  'FR-AST-32': { file: 'voice_assistant_test.dart', phases: ['assistant-draft'], audio: 'live' },
  'FR-AST-33': { file: 'voice_assistant_test.dart', phases: ['assistant-negative'], audio: 'live' },
  'FR-AST-34': { file: 'voice_assistant_test.dart', phases: ['assistant-file'], audio: 'file' },
  'FR-AST-35': { file: 'voice_assistant_test.dart', phases: ['assistant-transcript'], transcript: true },
  'FR-AST-36': { file: 'voice_assistant_test.dart', phases: ['assistant-digital-chat'], audio: 'digital' },
  'FR-AST-37': { file: 'voice_assistant_test.dart', phases: ['assistant-digital-draft'], audio: 'digital' },
  'FR-AST-38': { file: 'voice_assistant_test.dart', phases: ['assistant-digital-negative'], audio: 'digital' },
  'FR-AST-39': { file: 'voice_assistant_test.dart', phases: ['assistant-digital-navigation'], audio: 'digital' },
  'FR-AST-40': { file: 'voice_assistant_test.dart', phases: ['assistant-digital-updates'], audio: 'digital' },
  'FR-AST-41': { file: 'voice_assistant_test.dart', phases: ['assistant-noise-reliability'], audio: 'noise' },
  'FR-AST-42': { file: 'voice_assistant_test.dart', phases: ['assistant-noise-safety'], audio: 'noise' },
  'FR-HOF-24': { file: 'voice_test.dart', phases: ['voice-handoff'] },
  'FR-VCE-14': { file: 'voice_test.dart', phases: ['voice-dm'] },
  'FR-MED-08': { file: 'media_test.dart', phases: ['media'] },
  'FR-PUSH-05': { file: 'notifications_test.dart', phases: ['notification-grouping'] },
  'FR-PUSH-06': { file: 'notifications_test.dart', phases: ['notification-token'] },
  'FR-NAV-04': { file: 'lifecycle_test.dart', phases: ['resume'] },
  'FR-NAV-05': { file: 'lifecycle_test.dart', phases: ['session-seed', 'session-restore', 'session-empty'] },
  'FR-LINK-04': { file: 'invites_test.dart', phases: ['invites'] },
  'FR-JRN-05': { file: 'journeys_test.dart', phases: ['chat-journey'] },
  'FR-JRN-06': { file: 'journeys_test.dart', phases: ['handoff-seed', 'handoff-cold'] },
});
export const devicePackage = 'com.vocle.regression';
export const deviceSdk = '3.29.3';
export const standardDeviceIds = Object.keys(deviceCases).filter(id => !deviceCases[id].audio && !deviceCases[id].transcript);
export const liveVoiceIds = Object.keys(deviceCases).filter(id => deviceCases[id].audio === 'live');
export const prerecordedVoiceIds = Object.keys(deviceCases).filter(id => ['file', 'digital'].includes(deviceCases[id].audio));
export const noiseVoiceIds = Object.keys(deviceCases).filter(id => deviceCases[id].audio === 'noise');
export const hostedVoiceIds = [...prerecordedVoiceIds, ...noiseVoiceIds];
export const deviceExecutionCases = Object.freeze({
  ...deviceCases,
  'PILOT-CALL-NOTIFICATION': {
    file: 'call_notification_pilot_test.dart',
    phases: ['call-notification-pilot'],
  },
});

export function classifyDeviceDiagnostics(text) {
  const infrastructureFailure = /DeviceInfrastructureError|could not uniquely locate/.test(text);
  return {
    infrastructureFailure,
    assertionFailure: !infrastructureFailure &&
      /TestFailure|Expected:|Application framework exception|emit was called after an event handler completed|Bad state: Cannot emit new states after calling close|EXCEPTION CAUGHT BY (?:RENDERING|FLUTTER FRAMEWORK)/.test(text),
  };
}

export function resumedActivityState(text) {
  return text.split(/\r?\n/).filter((line) =>
    /\b(?:mResumedActivity|topResumedActivity|ResumedActivity)\s*[:=]/.test(line)).join(' ');
}

// A different top activity can be resumed before our Activity has finished
// onStop. Wait for its own state before returning it to the foreground.
export function activityLifecycleStates(text, packageName) {
  return text.split(/\bpackageName=/).slice(1).flatMap((block) => {
    if (block.split(/\s/, 1)[0] !== packageName) return [];
    const state = block.match(/\bstate=([A-Z_]+)\b/);
    return state ? [state[1]] : [];
  });
}

export function notificationShadeAction(xml, label) {
  const matches = [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) =>
    Object.fromEntries([...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])))
    .filter(node => node.package === 'com.android.systemui' && node.text === label &&
      node.clickable === 'true' && node.enabled === 'true');
  assert.equal(matches.length, 1, `Expected one enabled ${label} action in Android System UI`);
  const bounds = matches[0].bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  assert.ok(bounds, 'Notification shade action has no valid bounds');
  const [left, top, right, bottom] = bounds.slice(1).map(Number);
  assert.ok(right > left && bottom > top, 'Notification shade action is offscreen');
  return [String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))];
}

export function emulatorOrigin(raw) {
  const url = new URL(raw);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '10.0.2.2');
  assert.ok(url.port);
  assert.equal(url.pathname, '/');
  assert.equal(url.search + url.hash + url.username + url.password, '');
  return url.origin;
}

export function emulatorSerial(raw) {
  assert.match(raw, /^emulator-\d+$/);
  return raw;
}

export function selectedDeviceCases(raw) {
  const ids = raw ? raw.split(',') : standardDeviceIds;
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(Object.hasOwn(deviceExecutionCases, id), `Unknown device ID ${id}`);
  return ids;
}

// Restart evidence belongs to one run and must span distinct Android processes.
export function validateRestart(checkpoints, phases, runId) {
  const rows = phases.map((phase) => checkpoints.find((row) => row.phase === phase));
  assert.ok(rows.every(Boolean), 'Missing native restart phase');
  assert.ok(rows.every((row) => row.runId === runId && row.status === 'PASS'));
  assert.equal(new Set(rows.map((row) => row.processId)).size, phases.length,
    'Relaunch must execute in distinct processes');
  return rows;
}
