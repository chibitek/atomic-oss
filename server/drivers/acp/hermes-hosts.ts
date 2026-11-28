// The providers Atomic runs through Hermes: Nous Research alone, whose
// subscription works only in its own harness (Erick, 2026-11-22). Every other
// provider Hermes is signed in to (OpenAI Codex, OpenCode, OpenRouter,
// DeepInfra, a local Ollama) has an engine of its own in Atomic, so routing it
// through Hermes only added a second, failing way to the same account.
export const HERMES_HOSTS: ReadonlySet<string> = new Set(["nous"]);

/** The provider a Hermes ACP model id names (`nous:Hermes-4-405B` is "nous"). */
const hostOf = (modelId: string): string | undefined => /^([a-z0-9_-]+):/i.exec(modelId)?.[1]?.toLowerCase();

export const hermesOnlyHosts = <T extends { id: string; provider?: string }>(options: readonly T[]): T[] =>
  options.filter((option) => HERMES_HOSTS.has(hostOf(option.id) ?? option.provider ?? ""));
