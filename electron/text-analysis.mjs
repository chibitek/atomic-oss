// Text analysis for clipboard previews. Atomic Engineering, 2026-10-29.
// No network, no persistence; native Apple tagging when the helper is present.
import { execFile } from 'node:child_process';

export function localTextAnalysis(text) {
  const tokens = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter(s => s.isWordLike);
  const words = tokens.map(s => s.segment.toLowerCase());
  const sentenceCount = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)].filter(s => /[\p{L}\p{N}]/u.test(s.segment)).length;
  const counts = new Map(), pairs = new Map();
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'will', 'you', 'your', 'into']);
  words.forEach((word, i) => {
    if (/\p{L}/u.test(word) && word.length > 2 && !stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    if (i && /^[ \t]*$/.test(text.slice(tokens[i - 1].index + tokens[i - 1].segment.length, tokens[i].index)) && /\p{L}/u.test(word) && /\p{L}/u.test(words[i - 1])) { const pair = `${words[i - 1]} ${word}`; pairs.set(pair, (pairs.get(pair) ?? 0) + 1); if (!stop.has(words[i - 1]) && !stop.has(word)) counts.set(pair, (counts.get(pair) ?? 0) + 1); }
  });
  const rank = map => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([word]) => word);
  const entities = [];
  for (const [kind, pattern] of [['date', /\b\d{4}-\d{2}-\d{2}\b/g], ['money', /(?:[$€£¥]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:USD|EUR|GBP|JPY)\b)/g]]) {
    for (const match of text.matchAll(pattern)) if (!entities.some(e => e.text === match[0] && e.kind === kind)) entities.push({ text: match[0], kind });
  }
  return { wordCount: words.length, sentenceCount, entities: entities.slice(0, 40), keyPhrases: rank(counts), repeatedPhrases: rank(new Map([...pairs].filter(([, count]) => count > 1))), namedEntitiesAvailable: false };
}

export async function analyzeText(text, helper) {
  if (typeof text !== 'string' || text.length > 20_000) throw new Error('Select text up to 20,000 characters.');
  const fallback = localTextAnalysis(text);
  if (!helper) return fallback;
  return new Promise(resolve => {
    const child = execFile(helper, ['--analyze-text'], { timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) return resolve(fallback);
      try {
        const result = JSON.parse(stdout);
        resolve(typeof result.wordCount === 'number' && Array.isArray(result.entities) ? result : fallback);
      } catch { resolve(fallback); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

/** Clipboard never opts into subscription fallback, even when dictation does. */
export function createLocalModelAction(settings, request) {
  return async (text, action) => {
    if (!settings()?.autoCorrect) return { text: null, reason: 'Enable auto-correct in Dictation settings to use an on-device model.' };
    const result = await request('POST', '/api/dictation/cleanup', { text, action, allowSubscriptions: false }, AbortSignal.timeout(10_000));
    return result.ok ? result.body : { text: null, reason: 'On-device model unavailable. Original text kept.' };
  };
}
