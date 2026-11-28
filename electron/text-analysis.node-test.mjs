// Run: node --test electron/text-analysis.node-test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeText, localTextAnalysis, createLocalModelAction } from './text-analysis.mjs';

test('local counts, repeated phrases and date/money extraction preserve input', async () => {
  const text = 'Project review costs $42 on 2026-10-29. Project review starts tomorrow.';
  const result = localTextAnalysis(text);
  assert.equal(result.sentenceCount, 2);
  assert.ok(result.wordCount > 8);
  assert.ok(result.entities.some(e => e.kind === 'money' && e.text === '$42'));
  assert.ok(result.entities.some(e => e.kind === 'date' && e.text === '2026-10-29'));
  assert.ok(result.repeatedPhrases.includes('project review'));
  assert.equal(localTextAnalysis('  \n').sentenceCount, 0);
  assert.equal(result.keyPhrases.includes('29 project'), false);
  assert.equal(localTextAnalysis('End. Start. End. Start.').repeatedPhrases.includes('end start'), false);
  assert.equal(localTextAnalysis('こんにちは世界').wordCount > 0, true);
  assert.deepEqual(await analyzeText(text, '/missing-atomic-text-helper'), result);
  await assert.rejects(analyzeText('x'.repeat(20_001)), /20,000/);
});

test('clipboard model needs auto-correct and never enables cloud fallback', async () => {
  let requests = 0;
  const request = async (_method, _path, body) => {
    requests++;
    assert.equal(body.allowSubscriptions, false);
    return { ok: true, body: { text: 'Summary', source: 'apple-intelligence' } };
  };
  assert.equal((await createLocalModelAction(() => ({ autoCorrect: false }), request)('Project review.', 'summary')).text, null);
  assert.equal(requests, 0);
  assert.equal((await createLocalModelAction(() => ({ autoCorrect: true, useSubscriptions: true }), request)('Project review.', 'summary')).text, 'Summary');
  assert.equal(requests, 1);
});
