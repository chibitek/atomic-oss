// The alias table: which Artificial Analysis and LMArena names are which
// model Atomic runs, and which engine and model id runs it.
//
// Matching is deliberately conservative and always exact. A leaderboard name
// counts for a model when, after modelKey, it equals a name listed here (or
// in a person's alias override), or when the name without its effort part
// equals one of the model's ids ("Gemini 4 Neon (High)" is gemini-4-neon).
// Nothing is inferred from a family name or a sibling version; an unlisted
// name is reported as unmatched, with at most a suggestion that a person can
// confirm with an override.
//
// An engine's ids for one model resolve to that model whatever the spelling
// (model-ids.ts): "claude-fable-5.1" and "claude-fable-5-1-thinking-high"
// are claude-fable-5-1.
//
// Where a leaderboard lists several variants of one model (effort levels, a
// search build, the Codex harness), each variant is listed and the model is
// graded on its best one on that board.
//
// Artificial Analysis lists each effort as its own model ("GPT-6 Astra
// (medium)"); `aa` holds the name with the effort part taken off
// (parseAaName), and every effort of that name belongs to the model.
//
// Engine ids were read from the drivers' catalogs and the live /api/instances
// on Erick's Mac on 2026-09-25; Artificial Analysis names from its Data API
// the same day. The models added on 2026-11-22 take their leaderboard names
// from the LMArena boards of 2026-11-18 to 2026-11-20 and the Artificial
// Analysis rows of 2026-11-04, and their ids from the ids Erick's engines
// listed that day. Local Ollama models are not listed: a local tag is a
// quantized copy whose quality the leaderboards do not measure, so it is
// Añejo unless a person's override says otherwise.
import { lookupKeys, modelKey, partsEffort, variantKeys, variantParts, variantRank } from "./model-ids.ts";
import type { CatalogModel, LeaderboardRow, ModelLevelOverrides, SourceSnapshot, UnmatchedName } from "./types.ts";

type Run = CatalogModel["runs"][number];
const run = (driverKind: string, model: string, effort?: string): Run => ({ driverKind, model, ...(effort ? { effort } : {}) });
const claude = (model: string) => run("claudeAgent", model);
const codex = (model: string) => run("codex", model);
const cursor = (model: string) => run("cursorAgent", model);
const opencode = (model: string) => run("opencodeGo", `opencode/${model}`);
const hermes = (model: string) => run("hermesAgent", `nous:${model}`);
const droid = (model: string) => run("droidAgent", model);
const muse = (model: string) => run("museCode", model);
/** Hermes on a Z.ai key: the GLM Coding Plan (or a Z.ai API key) names these `zai:<model>`. */
const zai = (model: string) => run("hermesAgent", `zai:${model}`);

export const MODEL_CATALOG: readonly CatalogModel[] = [
  // Anthropic
  {
    id: "claude-fable-5-2", label: "Claude Fable 5.2",
    leaderboard: ["Claude Fable 5.2 (Max)", "Claude Fable 5.2 (xHigh)"],
    runs: [claude("claude-fable-5-2"), cursor("claude-fable-5-2-high"), opencode("claude-fable-5-2"), hermes("anthropic/claude-fable-5.2")],
  },
  {
    id: "claude-fable-5-1", label: "Claude Fable 5.1",
    aa: ["Claude Fable 5.1"], leaderboard: ["Claude Fable 5.1 (Max)", "claude-fable-5.1-max"],
    runs: [claude("claude-fable-5-1"), opencode("claude-fable-5-1"), hermes("anthropic/claude-fable-5.1")],
  },
  {
    id: "claude-fable-5", label: "Claude Fable 5",
    aa: ["Claude Fable 5"], leaderboard: ["Claude Fable 5 (High)", "claude-fable-5", "claude-fable-5-high"],
    runs: [claude("claude-fable-5"), cursor("claude-fable-5-thinking-high"), opencode("claude-fable-5"), hermes("anthropic/claude-fable-5")],
  },
  {
    id: "claude-opus-5-5", label: "Claude Opus 5.5",
    aa: ["Claude Opus 5.5"], leaderboard: ["claude-opus-5.5-max"],
    runs: [claude("claude-opus-5-5"), cursor("claude-opus-5-5-high"), opencode("claude-opus-5-5"), hermes("anthropic/claude-opus-5.5")],
  },
  {
    id: "claude-opus-5", label: "Claude Opus 5",
    aa: ["Claude Opus 5"], leaderboard: ["Claude Opus 5 (High)", "Claude Opus 5 (Max)", "claude-opus-5-high", "claude-opus-5-max"],
    runs: [claude("claude-opus-5"), cursor("claude-opus-5-high"), opencode("claude-opus-5"), hermes("anthropic/claude-opus-5"), droid("claude-opus-5")],
  },
  {
    id: "claude-opus-4-8", label: "Claude Opus 4.8",
    aa: ["Claude Opus 4.8"], leaderboard: ["Claude Opus 4.8 (High)", "claude-opus-4-8", "claude-opus-4-8-high"],
    runs: [opencode("claude-opus-4-8"), hermes("anthropic/claude-opus-4.8")],
  },
  {
    id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5",
    aa: ["Claude Sonnet 5.5"], leaderboard: ["Claude Sonnet 5.5 (Max)", "Claude Sonnet 5.5 (xHigh)", "Claude Sonnet 5.5 (High)"],
    runs: [claude("claude-sonnet-5-5"), cursor("claude-sonnet-5-5-high"), hermes("anthropic/claude-sonnet-5.5")],
  },
  {
    id: "claude-sonnet-5", label: "Claude Sonnet 5",
    aa: ["Claude Sonnet 5"], leaderboard: ["Claude Sonnet 5 (High)", "claude-sonnet-5-high", "claude-sonnet-5-search"],
    runs: [claude("claude-sonnet-5"), cursor("claude-sonnet-5-thinking-high"), opencode("claude-sonnet-5"), hermes("anthropic/claude-sonnet-5"), droid("claude-sonnet-5")],
  },
  {
    id: "claude-haiku-5-5", label: "Claude Haiku 5.5",
    aa: ["Claude Haiku 5.5"], leaderboard: ["Claude Haiku 5.5 (High)"],
    runs: [claude("claude-haiku-5-5"), cursor("claude-haiku-5-5-thinking-high"), hermes("anthropic/claude-haiku-5.5")],
  },
  {
    id: "claude-haiku-4-5", label: "Claude Haiku 4.5",
    aa: ["Claude 4.5 Haiku"], leaderboard: ["claude-haiku-4-5-20251001"],
    runs: [claude("claude-haiku-4-5"), opencode("claude-haiku-4-5"), hermes("anthropic/claude-haiku-4.5"), droid("claude-haiku-4-5-20251001")],
  },
  // OpenAI
  {
    id: "gpt-6.2-astra", label: "GPT-6.2 Astra",
    leaderboard: ["GPT-6.2 Astra (Max)"],
    runs: [codex("gpt-6.2-astra"), opencode("gpt-6.2-astra"), hermes("openai/gpt-6.2-astra")],
  },
  {
    id: "gpt-6.2-sol", label: "GPT-6.2 Sol",
    leaderboard: ["GPT-6.2 Sol (Max)"],
    runs: [codex("gpt-6.2-sol"), opencode("gpt-6.2-sol"), hermes("openai/gpt-6.2-sol")],
  },
  {
    id: "gpt-6.1-sol", label: "GPT-6.1 Sol",
    aa: ["GPT-6.1 Sol"], leaderboard: ["GPT-6.1 Sol (Max)", "GPT-6.1 Sol (Medium)"],
    runs: [codex("gpt-6.1-sol"), opencode("gpt-6.1-sol"), hermes("openai/gpt-6.1-sol"), run("hermesAgent", "openai-codex:gpt-6.1-sol")],
  },
  {
    id: "gpt-6.1-terra", label: "GPT-6.1 Terra",
    aa: ["GPT-6.1 Terra"], leaderboard: ["GPT-6.1 Terra (Max)", "GPT-6.1 Terra (Medium)"],
    runs: [codex("gpt-6.1-terra"), opencode("gpt-6.1-terra"), hermes("openai/gpt-6.1-terra")],
  },
  {
    id: "gpt-6-astra", label: "GPT-6 Astra",
    aa: ["GPT-6 Astra"], leaderboard: ["GPT 6 Astra (Max)", "gpt-6-astra-max"],
    runs: [codex("gpt-6-astra"), opencode("gpt-6-astra"), hermes("openai/gpt-6-astra")],
  },
  {
    id: "gpt-6-sol", label: "GPT-6 Sol",
    aa: ["GPT-6 Sol"], leaderboard: ["gpt-6-sol-max"],
    runs: [opencode("gpt-6-sol"), hermes("openai/gpt-6-sol")],
  },
  {
    id: "gpt-6-luna", label: "GPT-6 Luna",
    aa: ["GPT-6 Luna"], leaderboard: ["gpt-6-luna-max"],
    runs: [opencode("gpt-6-luna"), hermes("openai/gpt-6-luna")],
  },
  {
    id: "gpt-5.6-sol", label: "GPT-5.6 Sol",
    aa: ["GPT-5.6 Sol"], leaderboard: ["GPT 5.6 Sol (xHigh)", "gpt-5.6-sol-xhigh", "gpt-5.6-sol-xhigh (codex-harness)"],
    runs: [codex("gpt-5.6-sol"), cursor("gpt-5.6-sol-high"), opencode("gpt-5.6-sol"), droid("gpt-5.6-sol")],
  },
  {
    id: "gpt-5.6-terra", label: "GPT-5.6 Terra",
    aa: ["GPT-5.6 Terra"], leaderboard: ["GPT 5.6 Terra (xHigh)", "gpt-5.6-terra-xhigh", "gpt-5.6-terra-xhigh (codex-harness)"],
    runs: [codex("gpt-5.6-terra"), opencode("gpt-5.6-terra"), droid("gpt-5.6-terra")],
  },
  {
    id: "gpt-5.6-luna", label: "GPT-5.6 Luna",
    aa: ["GPT-5.6 Luna"], leaderboard: ["GPT 5.6 Luna (xHigh)", "gpt-5.6-luna-xhigh", "gpt-5.6-luna-xhigh (codex-harness)"],
    runs: [codex("gpt-5.6-luna"), cursor("gpt-5.6-luna-high"), opencode("gpt-5.6-luna")],
  },
  {
    id: "gpt-5.5", label: "GPT-5.5",
    // Not gpt-5.5-instant: that is a different, non-reasoning model.
    aa: ["GPT-5.5"], leaderboard: [
      "GPT 5.5", "GPT 5.5 (xHigh)", "gpt-5.5", "gpt-5.5-high", "gpt-5.5-search",
      "gpt-5.5 (codex-harness)", "gpt-5.5-high (codex-harness)", "gpt-5.5-xhigh (codex-harness)",
    ],
    runs: [codex("gpt-5.5"), opencode("gpt-5.5"), hermes("openai/gpt-5.5")],
  },
  // xAI
  {
    id: "grok-4.7", label: "Grok 4.7",
    aa: ["Grok 4.7"], leaderboard: ["Grok 4.7 (xHigh)", "grok-4.7-xhigh"],
    runs: [run("grokAgent", "grok-4.7"), cursor("grok-4.7-high"), opencode("grok-4.7"), hermes("x-ai/grok-4.7")],
  },
  {
    id: "grok-4.6", label: "Grok 4.6",
    aa: ["Grok 4.6"], leaderboard: ["Grok 4.6 (xHigh)", "grok-4.6-high"],
    runs: [run("grokAgent", "grok-4.6"), opencode("grok-4.6"), hermes("x-ai/grok-4.6"), droid("grok-4.6")],
  },
  {
    id: "grok-4.5", label: "Grok 4.5",
    aa: ["Grok 4.5"], leaderboard: ["Grok 4.5", "grok-4.5"],
    runs: [run("grokAgent", "grok-4.5"), cursor("cursor-grok-4.5-high"), opencode("grok-4.5")],
  },
  // Google. Antigravity names the effort in the model id; each id is the
  // same model, and the chip reads its effort from the id. The Gemini 4 ids
  // with an effort ("gemini-4-neon-high") join their model when an engine
  // offers them (withOfferedModels).
  {
    id: "gemini-4-carbon", label: "Gemini 4 Carbon",
    aa: ["Gemini 4 Carbon"], leaderboard: ["Gemini 4 Carbon (High)"],
    runs: [hermes("google/gemini-4-carbon")],
  },
  {
    id: "gemini-4-neon", label: "Gemini 4 Neon",
    leaderboard: ["Gemini 4 Neon (High)"],
    runs: [hermes("google/gemini-4-neon")],
  },
  {
    id: "gemini-4-argon", label: "Gemini 4 Argon",
    aa: ["Gemini 4 Argon"], leaderboard: ["Gemini 4 Argon (High)"],
    runs: [run("opencodeGo", "opencode-go/gemini-4-argon"), hermes("google/gemini-4-argon")],
  },
  {
    id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen",
    leaderboard: ["Gemini 4 Hydrogen (High)"],
    runs: [hermes("google/gemini-4-hydrogen")],
  },
  {
    id: "gemini-3.8-flash", label: "Gemini 3.8 Flash",
    aa: ["Gemini 3.8 Flash"], leaderboard: ["Gemini 3.8 Flash (High)", "gemini-3.8-flash-high"],
    runs: [run("antigravityAgent", "gemini-3.8-flash-high", "high"), run("antigravityAgent", "gemini-3.8-flash-medium", "medium"),
      run("antigravityAgent", "gemini-3.8-flash-low", "low"), opencode("gemini-3.8-flash"), hermes("google/gemini-3.8-flash"), run("openai-compat", "google/gemini-3.8-flash")],
  },
  {
    id: "gemini-3.7-flash", label: "Gemini 3.7 Flash",
    aa: ["Gemini 3.7 Flash"], leaderboard: ["Gemini 3.7 Flash (High)", "gemini-3.7-flash-high"],
    runs: [cursor("gemini-3.7-flash-high"), opencode("gemini-3.7-flash"), hermes("google/gemini-3.7-flash")],
  },
  {
    id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview",
    aa: ["Gemini 3.1 Pro Preview"], leaderboard: ["Gemini 3.1 Pro Preview", "gemini-3.1-pro-preview", "gemini-3.1-pro-grounding"],
    runs: [opencode("gemini-3.1-pro"), hermes("google/gemini-3.1-pro-preview"), droid("gemini-3.1-pro-preview")],
  },
  // Moonshot
  {
    id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro",
    aa: ["Kimi K3.1 Pro"], leaderboard: ["Kimi K3.1 Pro (Max)"],
    runs: [opencode("kimi-k3.1-pro"), hermes("moonshotai/kimi-k3.1-pro")],
  },
  {
    id: "kimi-k3", label: "Kimi K3",
    aa: ["Kimi K3"], leaderboard: ["Kimi K3 (Max)", "kimi-k3-max"],
    runs: [
      run("kimiAgent", "kimi-code/k3"), run("kimiAgent", "kimi-code/k3-256k"), codex("kimi-k3:cloud"),
      run("ollamaCloud", "kimi-k3"), run("openai-compat", "kimi-k3"), hermes("moonshotai/kimi-k3"), droid("kimi-k3"),
    ],
  },
  { id: "kimi-k2.7-code", label: "Kimi K2.7 Code", aa: ["Kimi K2.7 Code"], leaderboard: ["kimi-k2.7-code"], runs: [opencode("kimi-k2.7-code")] },
  { id: "kimi-k2.6", label: "Kimi K2.6", aa: ["Kimi K2.6"], leaderboard: ["kimi-k2.6"], runs: [opencode("kimi-k2.6")] },
  // Z.ai
  {
    id: "glm-5.3", label: "GLM 5.3",
    aa: ["GLM-5.3"], leaderboard: ["GLM 5.3 (Max)", "glm-5.3-max"],
    runs: [codex("glm-5.3:cloud"), opencode("glm-5.3"), hermes("z-ai/glm-5.3"), zai("glm-5.3")],
    ollama: ["glm-5.3:cloud"],
  },
  {
    id: "glm-5.3-flash", label: "GLM 5.3 Flash",
    aa: ["GLM 5.3 Flash"], leaderboard: ["GLM 5.3 Flash", "glm-5.3-flash"],
    runs: [codex("glm-5.3-flash:cloud"), opencode("glm-5.3-flash"), hermes("z-ai/glm-5.3-flash"), zai("glm-5.3-flash")],
    ollama: ["glm-5.3-flash:cloud"],
  },
  {
    id: "glm-5.2", label: "GLM 5.2",
    aa: ["GLM-5.2"], leaderboard: ["GLM 5.2 (Max)", "glm-5.2-max"],
    runs: [opencode("glm-5.2"), hermes("z-ai/glm-5.2"), droid("glm-5.2")],
    ollama: ["glm-5.2:cloud"],
  },
  // DeepSeek
  {
    id: "deepseek-v4-pro", label: "DeepSeek V4 Pro",
    aa: ["DeepSeek V4 Pro 0813"], leaderboard: ["DeepSeek V4 Pro", "DeepSeek V4 Pro (High) (0813)", "deepseek-v4-pro", "deepseek-v4-pro-high-20260813"],
    runs: [opencode("deepseek-v4-pro"), hermes("deepseek/deepseek-v4-pro"), run("openai-compat", "deepseek-v4-pro")],
    ollama: ["deepseek-v4-pro:cloud"],
  },
  {
    id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash",
    aa: ["DeepSeek V4.1 Flash"], leaderboard: ["Deepseek V4.1 Flash (Max)", "deepseek-v4.1-flash-max"],
    // DeepSeek's own API serves V4.1 Flash as "deepseek-flash" (api-docs, 2026-11-22).
    runs: [opencode("deepseek-v4.1-flash"), hermes("deepseek/deepseek-v4.1-flash"), run("openai-compat", "deepseek-flash")],
  },
  {
    id: "deepseek-v4-flash", label: "DeepSeek V4 Flash",
    leaderboard: ["deepseek-v4-flash", "deepseek-v4-flash-high"],
    runs: [codex("deepseek-v4-flash:cloud"), opencode("deepseek-v4-flash")],
  },
  // OpenAI's open-weight models on OpenAI-compatible hosts: Pollinations'
  // keyless "openai-fast" is gpt-oss-20b (its answers name the model);
  // Hugging Face and Cerebras serve gpt-oss-120b.
  {
    id: "gpt-oss-20b", label: "gpt-oss-20b", leaderboard: ["gpt-oss-20b"],
    runs: [run("openai-compat", "openai-fast"), run("openai-compat", "openai/gpt-oss-20b"), run("openai-compat", "gpt-oss-20b")],
  },
  {
    id: "gpt-oss-120b", label: "gpt-oss-120b", leaderboard: ["gpt-oss-120b"],
    // Hugging Face, Together, Groq and Cerebras name it plainly; Fireworks and Bedrock add a prefix.
    runs: [run("openai-compat", "openai/gpt-oss-120b"), run("openai-compat", "gpt-oss-120b"), run("openai-compat", "accounts/fireworks/models/gpt-oss-120b"), run("openai-compat", "openai.gpt-oss-120b-1:0")],
  },
  // Meta, through Muse Code (ids from dev.meta.ai/docs/models, 2026-10-23).
  // Muse Wonder 1.0 is not listed: the boards now carry "Muse Wonder" and
  // "Muse Wonder Full", and which of the two it is has not been settled, so
  // it is graded by the name Muse's own model list gives it, if that matches.
  {
    id: "muse-spark-1.3", label: "Muse Spark 1.3",
    aa: ["Muse Spark 1.3"], leaderboard: ["Muse Spark 1.3 (Max)"],
    runs: [muse("muse-spark-1.3")],
  },
  {
    id: "muse-spark-1.2", label: "Muse Spark 1.2",
    aa: ["Muse Spark 1.2"], leaderboard: ["Muse Spark 1.2 (xHigh)"],
    runs: [muse("muse-spark-1.2")],
  },
  // Others reachable through Hermes, OpenCode or their own API engines.
  { id: "qwen4-max", label: "Qwen4 Max", leaderboard: ["Qwen4-Max (xHigh)"], runs: [hermes("qwen/qwen4-max")] },
  {
    id: "qwen3.8-max", label: "Qwen3.8 Max",
    aa: ["Qwen3.8 Max (0902)"], leaderboard: ["Qwen3.8 Max", "qwen3.8-max", "qwen3.8-max-0902"],
    runs: [hermes("qwen/qwen3.8-max-0902")],
  },
  {
    id: "minimax-m3", label: "MiniMax M3",
    leaderboard: ["Minimax M3", "minimax-m3"],
    runs: [run("minimax", "MiniMax-M3"), hermes("minimax/minimax-m3")],
  },
  {
    id: "mistral-medium-3.5", label: "Mistral Medium 3.5",
    aa: ["Mistral Medium 3.5"], leaderboard: ["Mistral Medium 3.5", "mistral-medium-3.5"],
    runs: [run("mistral", "mistral-medium-3.5"), run("mistral", "mistral-medium-3-5"), run("vibeAgent", "mistral-medium-3.5")],
  },
  { id: "hy4", label: "Hy4", leaderboard: ["Hy4"], runs: [hermes("tencent/hy4")] },
  { id: "hy4-preview", label: "Hy4 preview", leaderboard: ["Hy4 preview", "hy4-preview"], runs: [hermes("tencent/hy4-preview")] },
  { id: "hy3", label: "Hy3", aa: ["Hy3"], leaderboard: ["Hy3", "hy3"], runs: [hermes("tencent/hy3")] },
  { id: "mimo-v2.6-pro", label: "MiMo V2.6 Pro", aa: ["MiMo-V2.6-Pro"], leaderboard: ["mimo-v2.6-pro"], runs: [hermes("xiaomi/mimo-v2.6-pro")] },
  { id: "mimo-v2.5-pro", label: "MiMo V2.5 Pro", aa: ["MiMo-V2.5-Pro"], leaderboard: ["Mimo V2.5 Pro", "mimo-v2.5-pro"], runs: [hermes("xiaomi/mimo-v2.5-pro")] },
  // On-device models no leaderboard grades: Añejo, like a local Ollama tag.
  { id: "apple-on-device", label: "Apple on-device model", leaderboard: [], runs: [run("appleIntelligence", "apple-on-device")] },
];

/** Models that run on this machine without a leaderboard grade, read as
 * local (Añejo unless overridden) exactly like a local Ollama tag. */
const ON_DEVICE_RUNS = new Set(["appleIntelligence\u0000apple-on-device"]);
export const onDeviceModel = (driverKind: string, model: string) => ON_DEVICE_RUNS.has(`${driverKind}\u0000${model}`);

/**
 * A leaderboard name as an id reads: lower case, brackets and spaces become
 * hyphens, version dots kept. Names are compared with modelKey, which also
 * folds the dots; "Qwen 3.8 27B" and "qwen3.8-27b" still do not meet, and
 * must both be listed.
 */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Variant words a suggestion may strip; never used to match. */
const VARIANT_SUFFIX = /-(max|xhigh|high|medium|low|search|thinking|grounding|preview|codex-harness|\d{8}|\d{4})$/;

export function suggestionFor(key: string, ids: ReadonlySet<string>): string | undefined {
  let base = key;
  for (let i = 0; i < 4; i += 1) {
    const next = base.replace(VARIANT_SUFFIX, "");
    if (next === base) break;
    base = next;
    if (ids.has(base)) return base;
  }
  return undefined;
}

export interface MatchResult {
  /** Catalog id -> source -> the model's best row on that source. */
  matches: Map<string, Map<string, LeaderboardRow>>;
  unmatched: UnmatchedName[];
}

/** The first of an id's keys that is a model in `known`, else the id with
 * every effort and speed part off. */
const baseKey = (key: string, known: { has(key: string): boolean }): string => lookupKeys(key).find((candidate) => known.has(candidate)) ?? variantKeys(key).at(-1)!;

/** Model key -> catalog id, for every id a catalog model goes by: its own
 * id, and each engine id with the effort and speed parts taken off (unless
 * what is left with them on is another model's id). */
const idIndexes = new WeakMap<readonly CatalogModel[], Map<string, string>>();
function idIndex(catalog: readonly CatalogModel[]): Map<string, string> {
  let index = idIndexes.get(catalog);
  if (index) return index;
  index = new Map();
  for (const model of catalog) if (!index.has(modelKey(model.id))) index.set(modelKey(model.id), model.id);
  const ids = new Set(index.keys());
  for (const model of catalog) {
    for (const { model: runModel } of [...model.runs, ...model.variantRuns ?? []]) {
      const key = baseKey(modelKey(bareModelId(runModel)), ids);
      if (!index.has(key)) index.set(key, model.id);
    }
  }
  idIndexes.set(catalog, index);
  return index;
}

/** Leaderboard name -> catalog id (null: a person's override ignores the
 * name; undefined: no model). A name a model lists wins, the first listed
 * when two models claim it, so a hand-written alias beats an engine's
 * label. Otherwise the name is tried as an id, with and then without its
 * effort part. */
export function nameResolver(
  catalog: readonly CatalogModel[],
  names: (model: CatalogModel) => readonly string[],
  aliasOverrides: ModelLevelOverrides["aliases"] = {},
): (name: string) => string | null | undefined {
  const listed = new Map<string, string>();
  for (const model of catalog) {
    for (const name of names(model)) if (!listed.has(modelKey(name))) listed.set(modelKey(name), model.id);
  }
  const ids = idIndex(catalog);
  const overrides = new Map<string, string | null>();
  for (const [name, target] of Object.entries(aliasOverrides)) overrides.set(modelKey(name), target);
  return (name) => {
    const key = modelKey(name);
    const override = overrides.get(key);
    if (override !== undefined) return override;
    const hit = listed.get(key);
    if (hit !== undefined) return hit;
    for (const candidate of variantKeys(key)) {
      const id = ids.get(candidate);
      if (id !== undefined) return id;
    }
    return undefined;
  };
}

/** Credits each leaderboard row to a catalog model, or reports it. */
export function matchSnapshots(
  snapshots: readonly SourceSnapshot[],
  catalog: readonly CatalogModel[],
  aliasOverrides: ModelLevelOverrides["aliases"] = {},
): MatchResult {
  const resolve = nameResolver(catalog, (model) => model.leaderboard, aliasOverrides);
  const ids = new Set(catalog.map((model) => model.id));

  const matches = new Map<string, Map<string, LeaderboardRow>>();
  const unmatched = new Map<string, UnmatchedName>();
  for (const snapshot of snapshots) {
    for (const row of snapshot.rows) {
      const id = resolve(row.name);
      if (id === null) continue;
      if (id === undefined) {
        const key = normalizeName(row.name);
        const seen = unmatched.get(key);
        if (seen) {
          if (!seen.sources.includes(snapshot.source)) seen.sources.push(snapshot.source);
        } else {
          const suggestion = suggestionFor(key, ids);
          unmatched.set(key, { name: row.name, organization: row.organization, sources: [snapshot.source], ...(suggestion ? { suggestion } : {}) });
        }
        continue;
      }
      let bySource = matches.get(id);
      if (!bySource) matches.set(id, (bySource = new Map()));
      const best = bySource.get(snapshot.source);
      if (!best || row.score > best.score) bySource.set(snapshot.source, row);
    }
  }
  return { matches, unmatched: [...unmatched.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The catalog id for an engine's model id, or null. Accepts the Ollama
 * bridge spellings (`ollama::tag`, `ollama-launch::tag`) for listed tags.
 * An id listed for another engine counts too: an engine that runs a model
 * under the same id another engine uses (Atomic Engine running a Hermes
 * id) runs the same model. So does any other spelling of a model's id, at
 * any effort or speed: "claude-fable-5.1" and "claude-fable-5-1-max" are
 * claude-fable-5-1. */
export function catalogIdFor(driverKind: string, model: string, catalog: readonly CatalogModel[] = MODEL_CATALOG): string | null {
  const tag = localTag(model);
  if (tag !== undefined) return catalog.find((entry) => entry.ollama?.includes(tag))?.id ?? null;
  const listed = catalog.find((entry) => entry.runs.some((r) => r.driverKind === driverKind && r.model === model))?.id ??
    catalog.find((entry) => [...entry.runs, ...entry.variantRuns ?? []].some((r) => r.model === model))?.id;
  if (listed !== undefined) return listed;
  const ids = idIndex(catalog);
  for (const key of lookupKeys(modelKey(bareModelId(model)))) {
    const id = ids.get(key);
    if (id !== undefined) return id;
  }
  return null;
}

/** A model an engine offers, as the instance list describes it. */
export interface OfferedModel {
  driverKind: string;
  model: string;
  label: string;
}

/** What follows the colon in an Ollama id: "cloud", "latest" or a size such as "8b". */
const OLLAMA_TAG = /:(?:cloud|latest|\d+(?:\.\d+)?[bkm](?:[-_][\w.-]+)?)$/i;

/** The model id without a router prefix or an Ollama tag: "nous:openai/gpt-6-sol"
 * is "gpt-6-sol" and "qwen3-coder:cloud" is "qwen3-coder". */
export function bareModelId(model: string): string {
  const last = model.split("/").pop() ?? model;
  if (last.includes("::")) return last;
  return last.replace(OLLAMA_TAG, "").replace(/^[\w.-]+:/, "");
}

type OfferedRun = Run & { parts: string[] };

/** A model's runs once the engines' ids are in: `plain` ids are ladder
 * rungs, and so is an engine's best variant when it offers the model only
 * at named efforts (Cursor's "claude-opus-5-5-high"); every other variant
 * takes the model's class without a rung of its own. */
function splitRuns(listed: CatalogModel["runs"], offered: readonly OfferedRun[]): Pick<CatalogModel, "runs" | "variantRuns"> {
  const runs: Run[] = [...listed, ...offered.filter((entry) => entry.parts.length === 0).map(({ parts: _parts, ...entry }) => entry)];
  const variants = offered.filter((entry) => entry.parts.length > 0);
  const promoted = new Set<OfferedRun>();
  for (const driverKind of new Set(variants.map((entry) => entry.driverKind))) {
    if (runs.some((entry) => entry.driverKind === driverKind)) continue;
    promoted.add(variants.filter((entry) => entry.driverKind === driverKind).reduce((best, entry) => (variantRank(entry.parts) < variantRank(best.parts) ? entry : best)));
  }
  const withEffort = ({ parts, ...entry }: OfferedRun): Run => ({ ...entry, ...(partsEffort(parts) ? { effort: partsEffort(parts)! } : {}) });
  const variantRuns = variants.filter((entry) => !promoted.has(entry)).map(withEffort);
  return { runs: [...runs, ...[...promoted].map(withEffort)], ...(variantRuns.length ? { variantRuns } : {}) };
}

/** The catalog with every model the engines offer. An id that is a model the
 * catalog knows, in any spelling and at any effort or speed, joins that
 * model; ids for one unlisted model are gathered the same way into one new
 * entry, named by its labels and its id so Artificial Analysis and LMArena
 * rows can grade it. Local Ollama tags stay out; they are Añejo unless
 * overridden (classOf). */
export function withOfferedModels(catalog: readonly CatalogModel[], offered: readonly OfferedModel[]): CatalogModel[] {
  const ids = idIndex(catalog);
  const joined = new Map<string, OfferedRun[]>();
  const added = new Map<string, { id?: string; label?: string; spelled: string; first: string; names: string[]; runs: OfferedRun[] }>();
  const seen = new Set<string>();
  for (const { driverKind, model, label } of offered) {
    if (localTag(model) !== undefined || seen.has(`${driverKind}\u0000${model}`)) continue;
    seen.add(`${driverKind}\u0000${model}`);
    if (catalog.some((entry) => [...entry.runs, ...entry.variantRuns ?? []].some((r) => r.model === model))) continue;
    const bare = bareModelId(model);
    const key = modelKey(bare);
    if (!key) continue;
    const base = baseKey(key, ids);
    const offeredRun = { driverKind, model, parts: variantParts(key, base) };
    const known = ids.get(base);
    if (known !== undefined) {
      joined.set(known, [...joined.get(known) ?? [], offeredRun]);
      continue;
    }
    let entry = added.get(base);
    if (!entry) {
      const spelled = bare.slice(0, bare.length - (key.length - base.length));
      added.set(base, (entry = { spelled: modelKey(spelled) === base ? spelled : base, first: bare, names: [], runs: [] }));
    }
    if (offeredRun.parts.length === 0 && entry.id === undefined) {
      entry.id = bare;
      entry.label = label;
    }
    entry.names.push(label);
    entry.runs.push(offeredRun);
  }
  return [
    ...catalog.map((entry) => {
      const runs = joined.get(entry.id);
      if (!runs) return entry;
      const split = splitRuns(entry.runs, runs);
      return { ...entry, ...split, ...(entry.variantRuns ? { variantRuns: [...entry.variantRuns, ...split.variantRuns ?? []] } : {}) };
    }),
    ...[...added.values()].map((entry): CatalogModel => {
      // Named in the engine's own spelling: the id an engine offers plainly,
      // else a lone variant as offered ("flux-2-max" may be a model, and
      // nothing says otherwise), else the variants' id without their parts.
      const lone = entry.runs.length === 1;
      const id = entry.id ?? (lone ? entry.first : entry.spelled);
      const names = [...new Set([...entry.names, id])];
      return { id, label: entry.label ?? (lone ? entry.names[0]! : id), aa: names, leaderboard: names, ...splitRuns([], entry.runs) };
    }),
  ];
}

/** The Ollama tag of a bridged model id (`ollama::tag`), else undefined. */
export function localTag(model: string): string | undefined {
  return /^ollama(?:-launch)?::(.+)$/.exec(model)?.[1];
}

/** The effort a model id itself names, for engines that put it there. */
export function runEffort(driverKind: string, model: string, catalog: readonly CatalogModel[] = MODEL_CATALOG): string | undefined {
  for (const entry of catalog) {
    const found = [...entry.runs, ...entry.variantRuns ?? []].find((r) => r.driverKind === driverKind && r.model === model);
    if (found) return found.effort;
  }
  return undefined;
}
