// Composer text rules shared by the webview and the tests.

/** The composer's text while dictating: what was typed before, then the live transcript. */
export function dictationText(before: string, spoken: string): string {
  const said = spoken.trim();
  if (!said) return before;
  if (!before.trim()) return said;
  return /\s$/.test(before) ? before + said : `${before} ${said}`;
}
