import { catalogCounts } from './catalog-contract.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { catalogCases, completeBackendSuccess, environmentContractVersion, selectBackend, statuses, suiteFiles, upstreamRef, upstreamRepository, validateResultSet } from './ci-contracts.mjs';
import { affectedModules, affectsFlutter } from './affected-modules.mjs';
import { masterSmokeFeature, masterSmokePassed, masterSmokeScope, selectMasterSmoke } from './master-smoke.mjs';

const targetSha = 'a'.repeat(40), harnessSha = 'b'.repeat(40), fingerprint = 'c'.repeat(64);
const cases = await catalogCases();
const selected = selectBackend(cases, 'backend-all');
const expectedIds = selected.map((item) => item.id);
const tally = Object.fromEntries(statuses.map((status) => [status, status === 'PASS' ? catalogCounts.tier.B : 0]));
const cleanup = { status: 'PASS' };
const provenance = { status: 'PASS', targetSha, harnessSha };
const reportArtifact = { digest: `sha256:${'d'.repeat(64)}`, expired: false };
const evidence = { schemaVersion: 1, environmentContractVersion, targetRepository: upstreamRepository, targetRef: upstreamRef,
  sourceKind: 'upstream-read-only', scope: 'backend-all', targetSha, harnessSha, fingerprint, result: 'PASS', verifiedBackendAll: true,
  provenance, cleanup, reportArtifactDigest: reportArtifact.digest, selectedIds: expectedIds, tally, resultsSha256: 'e'.repeat(64) };

test('catalog selection keeps every backend ID and all retained sanity cases', () => {
  assert.equal(selected.length, catalogCounts.tier.B);
  const subset = selectBackend(cases, 'backend-p0');
  assert(subset.length >= catalogCounts.coverage.EXISTING && subset.length < catalogCounts.tier.B);
  assert.equal(subset.filter((item) => item.coverage === 'EXISTING').length, catalogCounts.coverage.EXISTING);
});

test('fork changes select mapped modules; unknown shared changes select all', () => {
  assert.deepEqual(affectedModules(['medcollab-backend/src/features/handoffs/handoff.controller.js']), ['NOT', 'SRCH', 'HOF', 'JRN']);
  assert.deepEqual(affectedModules(['medcollab-backend/src/middleware/auth.js']), Object.keys(suiteFiles));
  assert.deepEqual(affectedModules(['tests/functional-regression/suites/handoffs.mjs']), Object.keys(suiteFiles));
  assert(affectedModules(['medcollab-backend/src/features/users/user.controller.js']).includes('HOME'));
  assert.deepEqual(affectedModules(['medcollab-backend/src/features/calls/call.service.js']), ['CALL']);
  assert.deepEqual(affectedModules(['medcollab-backend/src/socket/handlers/call.handler.js']), ['CALL']);
});

test('Flutter lane runs for client and reporter changes, and unknown diffs', () => {
  assert(affectsFlutter(['medcollab-app/lib/app.dart']));
  assert(affectsFlutter(['medcollab-app/test/functional_regression/runtime_recovery_test.dart']));
  assert(affectsFlutter(['tests/functional-regression/scripts/aggregate-flutter.mjs']));
  assert(affectsFlutter(['tests/reporting/report.mjs']));
  assert(affectsFlutter([]));
  assert(!affectsFlutter(['medcollab-backend/src/features/handoffs/handoff.controller.js']));
});

test('full success requires exact IDs, status, source and cleanup', () => {
  const results = selected.map((item) => ({ id: item.id, status: 'PASS' }));
  assert.equal(validateResultSet({ selected, results, targetSha, harnessSha, sourceKind: 'upstream-read-only', cleanup, provenance }).PASS, catalogCounts.tier.B);
  assert(completeBackendSuccess({ scope: 'backend-all', selected, tally, cleanup, provenance }));
  assert(!completeBackendSuccess({ scope: 'backend-p0', selected, tally, cleanup, provenance }));
  assert(!completeBackendSuccess({ scope: masterSmokeScope, selected, tally, cleanup, provenance }));
  assert.throws(() => validateResultSet({ selected, results: results.slice(1), targetSha, harnessSha, sourceKind: 'upstream-read-only', cleanup, provenance }), /Missing/);
  assert.throws(() => validateResultSet({ selected, results: [...results.slice(0, -1), results[0]], targetSha, harnessSha, sourceKind: 'upstream-read-only', cleanup, provenance }), /duplicate/);
  assert.throws(() => validateResultSet({ selected, results, targetSha, harnessSha, sourceKind: 'upstream-read-only', cleanup: { status: 'ERROR' }, provenance }), /Cleanup/);
});

test('master smoke uses exact selected cases and a separate verified verdict', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/vocle-functional-regression.yml', import.meta.url), 'utf8');
  const smokeJob = workflow.split(/^  master-smoke:\r?$/m).at(1);
  assert.ok(smokeJob);
  const [jobConfig, steps] = smokeJob.split(/^    steps:\r?$/m);
  assert.doesNotMatch(jobConfig, /\$\{\{\s*runner\./);
  const setup = steps.indexOf('VOCLE_FEATURE_OUTPUT=$RUNNER_TEMP/vocle-master-smoke');
  assert.ok(setup >= 0 && setup < steps.indexOf('Verify exact master commit and smoke scope'));
  const selection = selectMasterSmoke(cases);
  const backendIds = selection.filter((row) => row.tier === 'B').map((row) => row.id);
  const flutterIds = selection.filter((row) => row.tier === 'F').map((row) => row.id);
  const pass = (id) => ({ id, status: 'PASS' });
  const backend = { scope: masterSmokeScope, feature: masterSmokeFeature, targetSha,
    harnessSha: targetSha, result: 'PASS', verifiedBackendAll: false,
    selectedIds: backendIds, results: backendIds.map(pass) };
  const flutter = { feature: masterSmokeFeature, harnessSha: targetSha,
    source: { sha: targetSha, kind: 'commit', verified: true },
    complete: true, fullSuccess: true, cases: flutterIds.map(pass) };
  assert.deepEqual([backendIds.length, flutterIds.length], [12, 7]);
  assert(masterSmokePassed(cases, backend, flutter, targetSha));
  assert(!masterSmokePassed(cases, { ...backend, verifiedBackendAll: true }, flutter, targetSha));
  assert(!masterSmokePassed(cases, { ...backend, results: backend.results.slice(1) }, flutter, targetSha));
  assert(!masterSmokePassed(cases, backend, { ...flutter, cases: [...flutter.cases, flutter.cases[0]] }, targetSha));
  assert(!masterSmokePassed(cases, backend, { ...flutter, source: { ...flutter.source, sha: harnessSha } }, targetSha));
  assert.throws(() => selectMasterSmoke(cases.filter((row) => row.id !== 'FR-CALL-01')), /FR-CALL-01/);
});

test('PR target pins the exact head and full scope; unsupported contexts fail', () => {
  const script = fileURLToPath(new URL('./resolve-target.mjs', import.meta.url));
  const env = { ...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: upstreamRepository, VOCLE_PR_HEAD_REPOSITORY: upstreamRepository, VOCLE_PR_HEAD_SHA: targetSha };
  delete env.GITHUB_OUTPUT;
  const run = overrides => spawnSync(process.execPath, [script], { env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true });
  const good = run({});assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), { targetKind: 'pr-head', targetSha, scope: 'backend-all', targetRepository: upstreamRepository });
  for (const overrides of [{ VOCLE_PR_HEAD_SHA: 'invalid' }, { VOCLE_PR_HEAD_REPOSITORY: 'other/repo' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REPOSITORY: 'other/repo' }]) assert.notEqual(run(overrides).status, 0);
  const manual = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/testing/manual', GITHUB_SHA: harnessSha };
  const dispatched = run(manual);
  assert.equal(dispatched.status, 0, dispatched.stderr);
  assert.deepEqual(JSON.parse(dispatched.stdout), { targetKind: 'commit', targetSha: harnessSha, scope: 'backend-all', targetRepository: upstreamRepository });
  for (const overrides of [{ GITHUB_REF: 'refs/tags/release' }, { GITHUB_REF: 'refs/heads/' }, { GITHUB_REF: '' }, { GITHUB_SHA: '' }, { GITHUB_SHA: 'invalid' }, { GITHUB_REPOSITORY: 'other/repo' }]) assert.notEqual(run({ ...manual, ...overrides }).status, 0);
  const smoke = (overrides = {}) => spawnSync(process.execPath, [script, '--master-smoke'], {
    env: { ...env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: upstreamRef, GITHUB_SHA: targetSha, ...overrides },
    encoding: 'utf8', windowsHide: true,
  });
  const pushed = smoke();
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.deepEqual(JSON.parse(pushed.stdout), {
    targetKind: 'commit', targetSha, scope: masterSmokeScope, targetRepository: upstreamRepository,
  });
  for (const overrides of [{ GITHUB_REF: 'refs/heads/other' }, { GITHUB_SHA: 'invalid' }, { GITHUB_REPOSITORY: 'other/repo' }]) {
    assert.notEqual(smoke(overrides).status, 0);
  }
});
