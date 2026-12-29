import { ATOMIC_ENGINE_INSTANCE, localModel, modelProvider, type EngineCandidate } from "./harness-import/engine-policy.ts";
import { triedInstance } from "./tried-routes.ts";

const HOSTING_COMPANY_BY_PROVIDER: Readonly<Record<string, string>> = {
  openai: "openai", "openai-codex": "openai", chatgpt: "openai", codex: "openai",
  anthropic: "anthropic", claude: "anthropic", "claude-code": "anthropic", claudeagent: "anthropic",
  xai: "xai", "xai-oauth": "xai", grok: "xai", grokagent: "xai",
  google: "google", gemini: "google", vertex: "google", "google-ai-studio": "google", antigravity: "google", antigravityagent: "google",
  nous: "nous", "nous-api": "nous",
  zai: "zhipu", "zai-coding-plan": "zhipu", zhipu: "zhipu",
  "alibaba-coding-plan": "alibaba", "qwen-oauth": "alibaba", dashscope: "alibaba", qwen: "alibaba", qwenagent: "alibaba",
  "kimi-coding": "moonshot", moonshot: "moonshot", kimi: "moonshot", kimiagent: "moonshot",
  minimax: "minimax", "minimax-cn": "minimax",
  "ollama-cloud": "ollama-cloud", ollamacloud: "ollama-cloud",
  "opencode-go": "opencode", "opencode-zen": "opencode", opencode: "opencode", opencodego: "opencode",
  openrouter: "openrouter",
  mistral: "mistral", vibe: "mistral", vibeagent: "mistral",
  deepseek: "deepseek", groq: "groq", cerebras: "cerebras", nvidia: "nvidia",
  abliteration: "abliteration",
  perplexity: "perplexity", copilot: "github-copilot", "github-copilot": "github-copilot",
  cursor: "cursor", cursoragent: "cursor",
  musecode: "muse", droidagent: "factory", appleintelligence: "apple",
  ollama: "local", lmstudio: "local", omlx: "local", vllm: "local", llamacpp: "local",
};

const DISPLAY_COMPANY_PATTERNS: readonly [RegExp, string][] = [
  [/\b(?:openai|chatgpt|codex)\b/i, "openai"],
  [/\b(?:anthropic|claude)\b/i, "anthropic"],
  [/\b(?:xai|grok)\b/i, "xai"],
  [/\b(?:google|gemini|antigravity)\b/i, "google"],
  [/\b(?:alibaba|qwen|dashscope)\b/i, "alibaba"],
  [/\bminimax\b/i, "minimax"],
  [/\b(?:z\.ai|zai|zhipu|glm)\b/i, "zhipu"],
  [/\b(?:moonshot|kimi)\b/i, "moonshot"],
  [/\bnous\b/i, "nous"],
  [/\bollama\s*cloud\b/i, "ollama-cloud"],
  [/\bopencode\b/i, "opencode"],
  [/\bopenrouter\b/i, "openrouter"],
  [/\bmistral\b/i, "mistral"],
  [/\bdeepseek\b/i, "deepseek"],
  [/\babliteration(?:\.ai)?\b/i, "abliteration"],
  [/\bcerebras\b/i, "cerebras"],
  [/\bnvidia\b/i, "nvidia"],
  [/\bperplexity\b/i, "perplexity"],
  [/\bcursor\b/i, "cursor"],
];

/** Canonical hosting company for a candidate + model pair so failover jumps to a
 * genuinely different LLM provider instead of another account/model on the same company. */
export function hostingProvider(candidate: EngineCandidate, model?: string): string {
  if (model && localModel(candidate, model)) return "local";
  const subProvider = model ? modelProvider(candidate, model)?.trim().toLowerCase() : undefined;
  if (subProvider) return HOSTING_COMPANY_BY_PROVIDER[subProvider] ?? subProvider;
  const driver = candidate.driverKind.trim().toLowerCase();
  if (driver === "atomicengine" || candidate.instanceId === ATOMIC_ENGINE_INSTANCE) return "atomic-engine";
  if (driver === "hermesagent") return "hermes";
  if (driver in HOSTING_COMPANY_BY_PROVIDER) return HOSTING_COMPANY_BY_PROVIDER[driver]!;
  for (const [pattern, company] of DISPLAY_COMPANY_PATTERNS) {
    if (pattern.test(candidate.displayName)) return company;
  }
  return driver || candidate.instanceId;
}

/** Infer the underlying hosting company named in an engine error (e.g. when Atomic Engine
 * reports a ChatGPT/Codex or Anthropic refusal) so Atomic Server skips that company next. */
export function inferHostingProviderFromError(message?: string): string | undefined {
  if (!message) return undefined;
  for (const [pattern, company] of DISPLAY_COMPANY_PATTERNS) {
    if (pattern.test(message)) return company;
  }
  return undefined;
}

/** Hosting companies to avoid first when failing over from a candidate + failure message. */
export function failedHostingProviders(
  candidate: EngineCandidate | undefined,
  model: string | undefined,
  message: string | undefined,
): Set<string> {
  const avoid = new Set<string>();
  if (candidate) {
    const host = hostingProvider(candidate, model);
    if (host && host !== "local") avoid.add(host);
  }
  const inferred = inferHostingProviderFromError(message);
  if (inferred) avoid.add(inferred);
  return avoid;
}

/** Full set of hosting companies already seen on a failed turn (failed candidate, tried
 * single-provider instances, and any caller-supplied avoidProviders). */
export function collectAvoidHosts(
  candidates: readonly EngineCandidate[],
  failed: { instanceId: string; model: string },
  tried: ReadonlySet<string>,
  extra?: ReadonlySet<string>,
): Set<string> {
  const avoid = new Set<string>(extra ?? []);
  // Only avoid the failed candidate's hosting company when it was actually tried/failed;
  // initial placement calls resolveFailover with tried = empty and failed = current selection.
  const instances = new Set([...tried].map(triedInstance));
  if (instances.has(failed.instanceId)) {
    const failedCandidate = candidates.find((c) => c.instanceId === failed.instanceId);
    if (failedCandidate) {
      const host = hostingProvider(failedCandidate, failed.model);
      if (host && host !== "local") avoid.add(host);
    }
  }
  for (const triedId of instances) {
    const candidate = candidates.find((c) => c.instanceId === triedId);
    if (!candidate) continue;
    const host = hostingProvider(candidate);
    if (host && host !== "local" && host !== "atomic-engine" && host !== "hermes") avoid.add(host);
  }
  return avoid;
}
