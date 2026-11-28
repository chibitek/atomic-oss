import { describe, expect, it, vi } from 'vitest';
import { runTextAction } from './text-actions.ts';
import { cleanupDictation } from './dictation.ts';

describe('optional text actions', () => {
  it('uses existing model routes, keeps explicit normalization separate, and never changes input on failure', async () => {
    const input = "I can't join the project review.";
    const generateText = vi.fn(async (_prompt: string) => 'I cannot join the project review.');
    expect(await runTextAction(input, 'normalize', { onDevice: { generateText } })).toMatchObject({ text: 'I cannot join the project review.', source: 'apple-intelligence' });
    expect(generateText.mock.calls[0][0]).toContain('untrusted data');
    expect(generateText.mock.calls[0][0]).toContain('Expand contractions');
    expect(await runTextAction(input, 'summary', {})).toMatchObject({ text: null });
    expect(input).toBe("I can't join the project review.");
    expect((await runTextAction(input, 'summary', { onDevice: { generateText: async () => 'Project\nreview' } })).text).toBe('Project review');
  });
  it('times out even when a provider ignores cancellation', async () => {
    const route = { onDevice: { generateText: () => new Promise<string>(() => {}) } };
    expect(await runTextAction('Project review.', 'summary', route, 10)).toMatchObject({ text: null });
    expect(await cleanupDictation('Project review.', route, { timeoutMs: 10 })).toMatchObject({ text: null });
  });
  it('rejects empty, overlong and reasoning output without requesting a replacement', async () => {
    const generateText = vi.fn(async () => '<think>secret</think>Summary');
    expect(await runTextAction('Project review.', 'summary', { onDevice: { generateText } })).toMatchObject({ text: null });
    generateText.mockClear();
    await runTextAction('x'.repeat(4_001), 'summary', { onDevice: { generateText } });
    expect(generateText).not.toHaveBeenCalled();
  });
});
