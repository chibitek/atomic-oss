// The order `atomic/auto` walks when Claude Code or Codex use Atomic as a
// model source (docs/specs/atomic-model-source). Pure, so it tests without a
// server. Only models the local Ollama daemon serves are here: its `:cloud`
// models run on the Ollama Teams subscription, the rest run on this computer.
// Claude and ChatGPT sign-ins are never behind the gateway (spec, Boundaries).
export const ATOMIC_AUTO_GATEWAY_MODEL = "atomic/auto";

/** Erick's locked backup order (spec, Open questions): first when served. */
export const LOCKED_CLOUD_ORDER = ["glm-5.3:cloud", "deepseek-v4-pro:cloud", "qwen3.5:cloud"] as const;

const isCloud = (model: string) => /(^|[:-])cloud$/.test(model);

/** Subscription first (the locked cloud order, then every other `:cloud`
 * model in the order Ollama lists them), then local models. A model that is
 * resting after a usage or rate limit is skipped; when every model rests the
 * whole list is tried anyway, since a rest is only an estimate. */
export function autoLadder(
  available: readonly string[],
  resting: (model: string) => boolean = () => false,
  locked: readonly string[] = LOCKED_CLOUD_ORDER,
): string[] {
  const unique = [...new Set(available.filter((model) => model && model !== ATOMIC_AUTO_GATEWAY_MODEL))];
  const ordered = [
    ...locked.filter((model) => unique.includes(model)),
    ...unique.filter((model) => isCloud(model) && !locked.includes(model)),
    ...unique.filter((model) => !isCloud(model)),
  ];
  const awake = ordered.filter((model) => !resting(model));
  return awake.length ? awake : ordered;
}

/** What one request walks: the ladder for `atomic/auto`, else the one model asked for. */
export function modelsFor(asked: string, available: readonly string[], resting?: (model: string) => boolean): string[] {
  if (asked === ATOMIC_AUTO_GATEWAY_MODEL) return autoLadder(available, resting);
  return available.includes(asked) ? [asked] : [];
}
