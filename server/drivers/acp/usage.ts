/** One turn's token counts from an ACP prompt result.
 *
 * opencode 1.18.25 keeps only the uncached share in inputTokens and reports
 * cache reads beside it (omitted when 0); some agents count them inside
 * inputTokens. `input` is the whole prompt with `cachedInput` naming its cached
 * part, the same convention as the Claude driver and the store, and totalTokens
 * tells the two wire shapes apart. Cache writes stay out of `input`, and an
 * absent cache count leaves cachedInput out: absent is not zero. */
export function acpTokenUsage(raw: unknown): { input: number; output: number; cachedInput?: number } | null {
  const usage = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const count = (value: unknown) => typeof value === "number" ? value : undefined;
  const inputTokens = count(usage.inputTokens), outputTokens = count(usage.outputTokens);
  if (inputTokens === undefined && outputTokens === undefined) return null;
  const input = inputTokens ?? 0;
  const output = outputTokens ?? 0;
  const cached = count(usage.cachedReadTokens) ?? 0;
  if (cached <= 0) return { input, output };
  const total = count(usage.totalTokens);
  const exclusive = total === undefined || total >= input + output + cached;
  return exclusive ? { input: input + cached, output, cachedInput: cached } : { input, output, cachedInput: Math.min(cached, input) };
}
