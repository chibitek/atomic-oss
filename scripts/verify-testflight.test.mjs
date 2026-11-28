// verify-testflight regression checks: Atomic Engineering, 2026-10-16.
// Run: pnpm exec vitest run scripts/verify-testflight.test.mjs (no credentials or network).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { summarize, retryable } from './verify-testflight.mjs';

test('temporary failures retry but authorization and invalid routes do not', () => {
  for (const status of [408, 429, 500, 502, 503, 504]) assert.equal(retryable(status, 22), true);
  assert.equal(retryable('000', 28), true);
  for (const status of [400, 401, 403, 404, 422]) assert.equal(retryable(status, 22), false);
  assert.equal(retryable(403, 28), false);
  assert.equal(retryable('000', 60), false); // Certificate validation must not be bypassed.
});

test('verification requires exact app, build, internal group relationship and testing state', () => {
  const expected = { buildId: 'sample-build', bundleId: 'com.example.app', groupName: 'Example Internal' };
  const document = { data: { type: 'builds', id: expected.buildId,
    attributes: { version: '1', processingState: 'VALID', expired: false },
    relationships: { app: { data: { id: 'sample-app' } },
      betaGroups: { data: [{ id: 'sample-group' }] }, buildBetaDetail: { data: { id: 'sample-detail' } } } },
    included: [
      { type: 'apps', id: 'sample-app', attributes: { bundleId: expected.bundleId } },
      { type: 'betaGroups', id: 'sample-group', attributes: { name: expected.groupName, isInternalGroup: true } },
      { type: 'buildBetaDetails', id: 'sample-detail', attributes: { internalBuildState: 'IN_BETA_TESTING' } },
    ] };
  assert.equal(summarize(document, null, expected).verified, true);
  assert.throws(() => summarize(document, null, { ...expected, bundleId: 'com.example.other' }));
  assert.throws(() => summarize(document, null, { ...expected, buildId: 'another-build' }));
  const change = mutation => { const copy = structuredClone(document); mutation(copy); return summarize(copy, null, expected); };
  assert.equal(change(d => { d.data.relationships.betaGroups.data = []; }).verified, false);
  assert.equal(change(d => { d.included[1].attributes.isInternalGroup = false; }).verified, false);
  assert.equal(change(d => { d.data.attributes.expired = true; }).verified, false);
  assert.equal(change(d => { d.data.attributes.processingState = 'PROCESSING'; }).verified, false);
  assert.equal(change(d => { d.included.pop(); }).verified, false);
  assert.equal(change(d => { d.included[2].attributes.internalBuildState = 'READY_FOR_BETA_TESTING'; }).verified, false);
  const detail = { data: document.included[2] };
  document.included.pop();
  assert.equal(summarize(document, detail, expected).verified, true);
});
