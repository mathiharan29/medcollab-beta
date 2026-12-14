import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { catalogCountIssues, frozenCatalogIssues } from './catalog-contract.mjs';

const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const { cases } = await readJson('../catalog.json');
const baseline = await readJson('../contracts/catalog-baseline.json');

test('reviewed counts and frozen rows match the catalog', () => {
  assert.deepEqual(catalogCountIssues(cases), []);
  assert.deepEqual(frozenCatalogIssues(cases, baseline), []);
});

test('frozen contract rejects content edits and reordering', () => {
  const edited = structuredClone(cases);
  edited[0].expected += ' changed';
  assert.deepEqual(frozenCatalogIssues(edited, baseline), ['Original 187 catalog rows changed']);
  const reordered = [...cases];
  [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
  assert.ok(frozenCatalogIssues(reordered, baseline).includes('Original ID ordering changed'));
});

test('counts reject missing and duplicate rows and a changed tier', () => {
  assert.notEqual(catalogCountIssues(cases.slice(1)).length, 0);
  assert.ok(catalogCountIssues([cases[1], ...cases.slice(1)]).includes('Duplicate catalog IDs'));
  const changedTier = [{ ...cases[0], tier: 'D' }, ...cases.slice(1)];
  assert.ok(catalogCountIssues(changedTier).includes('B tier count mismatch'));
  assert.ok(catalogCountIssues(changedTier).includes('D tier count mismatch'));
});
