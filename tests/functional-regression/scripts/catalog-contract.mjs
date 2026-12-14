import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const catalogCounts = JSON.parse(
  readFileSync(new URL('../contracts/catalog-counts.json', import.meta.url), 'utf8'),
);

const dimensions = ['tier', 'coverage', 'priority', 'module'];

export function catalogCountIssues(cases) {
  const issues = [];
  if (catalogCounts.schemaVersion !== 1 || !Number.isSafeInteger(catalogCounts.total) || catalogCounts.total < 1) {
    throw new Error('Invalid catalog count contract version or total');
  }
  if (cases.length !== catalogCounts.total) {
    issues.push(`Expected ${catalogCounts.total} cases; found ${cases.length}`);
  }
  if (new Set(cases.map(row => row.id)).size !== cases.length) {
    issues.push('Duplicate catalog IDs');
  }
  for (const dimension of dimensions) {
    const expected = Object.entries(catalogCounts[dimension]);
    if (expected.some(([, count]) => !Number.isSafeInteger(count) || count < 1) ||
        expected.reduce((sum, [, count]) => sum + count, 0) !== catalogCounts.total) {
      throw new Error(`Invalid catalog count contract for ${dimension}`);
    }
    for (const [value, count] of expected) {
      if (cases.filter(row => row[dimension] === value).length !== count) {
        issues.push(`${value} ${dimension} count mismatch`);
      }
    }
  }
  return issues;
}

export function frozenCatalogIssues(cases, baseline) {
  const issues = [];
  if (baseline.count !== 187 || baseline.ids.length !== baseline.count) {
    issues.push('Invalid frozen catalog scope');
  }
  const original = cases.slice(0, baseline.count);
  const digest = createHash('sha256').update(JSON.stringify(original)).digest('hex');
  if (digest !== baseline.casesSha256) issues.push('Original 187 catalog rows changed');
  if (JSON.stringify(original.map(row => row.id)) !== JSON.stringify(baseline.ids)) {
    issues.push('Original ID ordering changed');
  }
  return issues;
}
