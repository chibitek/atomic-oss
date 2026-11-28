// One spelling for the ids engines use and the names leaderboards print.
//
// Engines spell one model many ways: "claude-fable-5-1" and
// "claude-fable-5.1", "Kimi-K3" and "kimi-k3", and one id per effort or speed
// ("claude-fable-5-1-thinking-high", "gpt-5.5-low-fast"). Graded apart, each
// spelling took whatever a leaderboard name happened to match and the rest
// fell to the Añejo default. modelKey gives every spelling of a name one key;
// variantKeys takes the effort and speed parts off, one at a time, so an id
// can be looked up as the model it runs.
//
// Still exact: a key either equals a known model's key or it does not.
// Nothing here compares families or guesses a sibling; familyOf exists only
// so a version newer than every graded one can inherit (classes.ts).

/** Lower case, every run of other characters one hyphen: "Claude Fable 5.1
 * (Max)", "claude-fable-5.1-max" and "claude-fable-5-1-max" are one key. */
export function modelKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

const EFFORT_WORDS: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
const VARIANT_PART = /-(thinking|minimal|low|medium|high|xhigh|max|fast)$/;
const LATEST = "-latest";

/** Names whose last word reads as an effort or a speed but is the model:
 * Alibaba's Max line ("qwen3.8-max" is not "qwen3.8" at max effort) and
 * xAI's Fast line ("grok-4-fast" is a smaller model than "grok-4"). */
const NAMED_BY_SUFFIX: readonly RegExp[] = [/^(?:qwen|qvq)[a-z0-9-]*-max$/, /^grok(?:-\d+)+-fast$/];

/** `key`, then `key` with each trailing effort or speed part taken off in
 * turn: "gpt-5-5-high-fast", "gpt-5-5-high", "gpt-5-5". */
export function variantKeys(key: string): string[] {
  const out = [key];
  let base = key;
  while (!NAMED_BY_SUFFIX.some((named) => named.test(base))) {
    const next = base.replace(VARIANT_PART, "");
    if (next === base || !next) break;
    out.push(next);
    base = next;
  }
  return out;
}

/** Every key an id may be known by: variantKeys, then the same for the id
 * without a trailing "-latest". The alias is only ever taken off to reach a
 * model that is known ("deepseek-v4-flash-latest"); "claude-fable-latest"
 * names no one version, and stays itself. */
export function lookupKeys(key: string): string[] {
  const keys = variantKeys(key);
  const last = keys.at(-1)!;
  return last.endsWith(LATEST) && last.length > LATEST.length ? [...keys, ...variantKeys(last.slice(0, -LATEST.length))] : keys;
}

/** What was taken off `key` to reach `base`, e.g. ["high", "fast"]. */
export const variantParts = (key: string, base: string): string[] => (key === base ? [] : key.slice(base.length + 1).split("-"));

/** The effort an id's variant parts name, if any. */
export const partsEffort = (parts: readonly string[]): string | undefined => parts.find((part) => EFFORT_WORDS.includes(part));

/** How well a variant stands for its model on a ladder, lower is better: the
 * efforts a class is graded on first (high, then medium), thinking before
 * not, a speed or "latest" alias last. */
export function variantRank(parts: readonly string[]): number {
  const effort = partsEffort(parts);
  const order = ["high", "medium", "xhigh", "max", undefined, "low", "minimal"];
  return (parts.includes("fast") || parts.includes("latest") ? 100 : 0) + order.indexOf(effort) * 2 + (parts.includes("thinking") ? 0 : 1);
}

export interface ModelFamily {
  /** The name around the version: "claude-fable-#" for claude-fable-5-2,
   * "gpt-#sol" for gpt-5-6-sol. */
  family: string;
  /** The version's parts as written ("5", "2"); empty for a "-latest" alias. */
  version: string[];
  /** A "<family>-latest" alias: newer than any numbered version. */
  latest?: true;
}

/** The family and version a key names, or undefined when it has no version.
 * A date or a size is not a version: "claude-opus-4-20250514" is version 4
 * of its own family, "qwen3-8-27b" version 3.8 of "qwen#27b", and
 * "mistral-large-2407" has none. */
export function familyOf(key: string): ModelFamily | undefined {
  const base = variantKeys(key).at(-1)!;
  if (base.endsWith(LATEST)) return { family: `${base.slice(0, -LATEST.length)}-#`, version: [], latest: true };
  const match = /^(.*?)(?<!\d)(\d{1,3}(?:-\d{1,2})*)(?=-|$)(?:-(.*))?$/.exec(base);
  return match ? { family: `${match[1]}#${match[3] ?? ""}`, version: match[2]!.split("-") } : undefined;
}

const compareParts = (a: readonly string[], b: readonly string[], value: (part: string, index: number) => number): number => {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = value(a[index] ?? "0", index) - value(b[index] ?? "0", index);
    if (difference) return difference;
  }
  return 0;
};

/** Versions as vendors mostly mean them, minor parts read as decimals: 4.20
 * is before 4.3. */
export const compareVersions = (a: readonly string[], b: readonly string[]): number =>
  compareParts(a, b, (part, index) => (index === 0 ? Number(part) : Number(`0.${part}`)));

/** Is `a` newer than `b` however the minor part is read? 5.3 is newer than
 * 5.2 either way; 4.20 against 4.7 depends on the reading, so it is not. */
export function newerVersion(a: ModelFamily, b: ModelFamily): boolean {
  if (b.latest) return false;
  if (a.latest) return true;
  return compareVersions(a.version, b.version) > 0 && compareParts(a.version, b.version, (part) => Number(part)) > 0;
}
