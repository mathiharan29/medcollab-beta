export const masterSmokeFeature = 'master-smoke';
export const masterSmokeScope = 'backend-master-smoke';

const expected = {
  B: ['FR-AUTH-08', 'FR-NOT-01', 'FR-SUP-06', 'FR-CALL-01', 'FR-CALL-03',
    'FR-CALL-04', 'FR-CALL-05', 'FR-CALL-06', 'FR-CALL-07', 'FR-CALL-08',
    'FR-CALL-09', 'FR-CALL-22'],
  F: ['FR-NAV-07', 'FR-AST-25', 'FR-AST-44', 'FR-CALL-02', 'FR-CALL-10',
    'FR-CALL-11', 'FR-CALL-23'],
};

export function selectMasterSmoke(cases) {
  const byId = new Map(cases.map((row) => [row.id, row]));
  for (const [tier, ids] of Object.entries(expected)) {
    for (const id of ids) {
      const row = byId.get(id);
      if (row?.tier !== tier || row.coverage !== 'NEW') {
        throw new Error(`Master smoke requires ${id} in tier ${tier}`);
      }
      if (row.dependencies.some((dependency) => !ids.includes(dependency))) {
        throw new Error(`Master smoke dependency missing for ${id}`);
      }
    }
  }
  return cases.filter((row) => expected[row.tier]?.includes(row.id));
}

export function masterSmokePassed(cases, backend, flutter, sha) {
  const selected = selectMasterSmoke(cases);
  const exact = (actual, tier) => {
    if (!Array.isArray(actual)) return false;
    const ids = selected.filter((row) => row.tier === tier).map((row) => row.id).sort();
    return JSON.stringify([...actual].sort()) === JSON.stringify(ids);
  };
  return /^[a-f0-9]{40}$/.test(sha || '') &&
    backend.scope === masterSmokeScope && backend.feature === masterSmokeFeature &&
    backend.targetSha === sha && backend.harnessSha === sha &&
    backend.result === 'PASS' && backend.verifiedBackendAll === false &&
    exact(backend.selectedIds, 'B') &&
    exact(backend.results?.map((row) => row.id), 'B') &&
    backend.results.every((row) => row.status === 'PASS') &&
    flutter.feature === masterSmokeFeature && flutter.harnessSha === sha &&
    flutter.source?.sha === sha && flutter.source?.kind === 'commit' && flutter.source?.verified === true &&
    flutter.complete === true && flutter.fullSuccess === true &&
    exact(flutter.cases?.map((row) => row.id), 'F') &&
    flutter.cases.every((row) => row.status === 'PASS');
}
