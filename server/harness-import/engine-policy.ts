// Which engine an imported bot runs on. Grok Bot ran every bot on one cloud;
// Atomic has many engines, so each bot goes to the first engine that is
// installed, signed in and paid for by a subscription, in an order that
// suits its job. Pay-per-token engines are the last resort.
import type { EngineAccess, ModelCatalog, ProviderSnapshot } from "../contracts.ts";
import type { ModelSelection } from "../../shared/wire.ts";
import type { BotTier } from "../../shared/engine-tiers.ts";
import type { Billing } from "../../shared/provider-accounts.ts";
import { decodeInjectId } from "../drivers/local-inject.ts";
import { isOllamaCloudModel } from "../../shared/local-models.ts";

export const ATOMIC_ENGINE_INSTANCE = "atomic-engine";

export interface EngineCandidate {
  instanceId: string;
  driverKind: string;
  displayName: string;
  snapshot: ProviderSnapshot;
  models: ModelCatalog;
  capabilities?: { agentsMcp?: boolean; chatOnly?: boolean; computerMcp?: boolean; localComputerMcp?: boolean };
  access?: EngineAccess;
  /** How the provider account this engine was added as is paid
   * (shared/provider-accounts.ts): a flat plan used through a key (the Qwen
   * Coding Plan on an OpenAI-compatible endpoint) is a subscription. Absent
   * when the engine is not a provider account. */
  billing?: Billing;
  /** Added as a provider that needs no key (Pollinations): last in the free chain. */
  keyless?: boolean;
}

export interface EngineOption {
  /** `instanceId` alone, or `instanceId#model` when one instance offers two tiers (GLM on Ollama Cloud). */
  id: string;
  label: string;
  selection: ModelSelection;
  /** Billed per token rather than by a subscription. */
  paid: boolean;
  /** Can reach teammates (delegate_bot, create_bot). */
  delegates: boolean;
}

/** A bot's job is its tier (shared/engine-tiers.ts). */
export type EngineIntent = BotTier;

type Tier = { driverKind: string; model?: RegExp; label?: string };

const CLAUDE: Tier = { driverKind: "claudeAgent" };
const CODEX: Tier = { driverKind: "codex" };
const GROK: Tier = { driverKind: "grokAgent" };
const KIMI: Tier = { driverKind: "kimiAgent" };
const MINIMAX: Tier = { driverKind: "minimax" };
const GLM: Tier = { driverKind: "ollamaCloud", model: /glm/i, label: "GLM" };
const QWEN: Tier = { driverKind: "qwenAgent" };
const OLLAMA: Tier = { driverKind: "ollamaCloud" };

/** Subscription engines, best first. Other engines rank after them, and
 * engines billed per token come last. */
const SUBSCRIPTION_ORDER: readonly Tier[] = [CLAUDE, CODEX, GROK, KIMI, MINIMAX, GLM, QWEN, OLLAMA];
/** Drivers that only ever bill per token: an OpenAI-compatible endpoint
 * (the gateway), Mistral's API and xAI's API. */
const PER_TOKEN_KINDS = new Set(["openai-compat", "mistral", "grok"]);

const FIRST: Record<EngineIntent, readonly Tier[]> = {
  orchestrator: [],
  research: [GROK],
  engineering: [CLAUDE, CODEX],
  writing: [],
  routine: [],
};

const RESEARCH = /\b(research(?:er)?|intel(?:ligence)?|news|trends?|x\.com|twitter|market scan|competitor)\b/i;
const ENGINEERING = /\b(engineer(?:ing)?|developer|coding|code review|devops|github|pull request|deploy(?:s|ment)?)\b/i;
/** Watches, monitors, health checks, boards, reminders and uploads: short,
 * repetitive jobs a cheap or local model does well. Read from the name and
 * title only, since most instructions mention a reminder or a check somewhere. */
const ROUTINE = /\b(watch(?:er|es)?|monitor(?:s|ing)?|health ?checks?|boards?|reminders?|uploads?|enforcer|security)\b/i;

/** What a bot mostly does, from its name, title and instructions. The name
 * and title decide first: a Research bot that mentions GitHub is research.
 * A Chief of Staff orchestrates; anything else unmatched is writing and
 * operations. */
export function engineIntent(bot: { chiefOfStaff: boolean; name: string; title: string; persona: string }): EngineIntent {
  if (bot.chiefOfStaff) return "orchestrator";
  const heading = `${bot.name} ${bot.title}`;
  if (RESEARCH.test(heading)) return "research";
  if (ENGINEERING.test(heading)) return "engineering";
  if (ROUTINE.test(heading)) return "routine";
  if (RESEARCH.test(bot.persona)) return "research";
  if (ENGINEERING.test(bot.persona)) return "engineering";
  return "writing";
}

const ready = (candidate: EngineCandidate) =>
  candidate.snapshot.state === "available" && candidate.snapshot.authenticated !== false && Boolean(candidate.models.default);

/** Pay per token only on evidence: the billing of the provider account the
 * engine was added as (a flat plan used through a key, like the Qwen Coding
 * Plan, is a subscription); Ollama Cloud, a flat plan used through a key;
 * else a metered snapshot, a per-token driver or a sign-in with an API key.
 * An engine Atomic cannot tell about (Cursor, Antigravity) is not labelled;
 * it still ranks after the subscription list. A free-tier account
 * (billing: "free") is never pay per token. */
export const paidCandidate = (candidate: EngineCandidate) => {
  if (candidate.billing) return candidate.billing === "payPerUse";
  if (candidate.driverKind === "ollamaCloud") return false;
  return candidate.snapshot.billing === "metered" || PER_TOKEN_KINDS.has(candidate.driverKind) ||
    candidate.snapshot.account?.method === "api-key";
};

/** A provider account added as a permanent free tier (shared/
 * provider-accounts.ts, billing: "free"): its own band in resolveLadder,
 * after subscriptions and before keys, when "Allow free models" is on. */
export const freeCandidate = (candidate: EngineCandidate) => candidate.billing === "free";

// ── billing per model, on engines that run many providers ────────────────
// Hermes, and Atomic Engine (built on it), run models from every provider
// they are configured for, as `<provider>:<model>` ("deepinfra:XiaomiMiMo/
// MiMo-V2.6-Pro", "nous:xiaomi/mimo-v2.6-pro"). The engine is not paid one
// way: each model is paid as its provider is.

/** Providers on such engines that are flat plans: Nous Portal (its login and
 * its API key, `nous-api`: Erick, 2026-11-15), the Kimi,
 * Z.ai GLM and OpenCode Go coding plans, and the subscription sign-ins (ChatGPT, GitHub
 * Copilot, Qwen). */
const FLAT_PLAN_PROVIDERS = new Set(["nous", "nous-api", "kimi-coding", "opencode-go", "openai-codex", "copilot", "qwen-oauth", "zai-coding-plan"]);
/** Providers that run on this machine: free, and never a stand-in for a
 * frontier model (resolveFailover). */
const LOCAL_PROVIDERS = new Set(["custom", "lmstudio", "ollama", "vllm", "llamacpp", "omlx", "exo", "unsloth"]);

export const multiProviderEngine = (candidate: Pick<EngineCandidate, "instanceId" | "driverKind">) =>
  candidate.driverKind === "hermesAgent" || candidate.instanceId === ATOMIC_ENGINE_INSTANCE;

/** The provider a model runs on, on an engine that runs many; undefined
 * elsewhere, and for an id with no provider (Hermes' own config default).
 * The engine's own catalog may name the plan behind the id's prefix: Hermes
 * lists a Z.ai key on the GLM Coding Plan endpoint as `zai:<model>` with
 * provider `zai-coding-plan`, a flat plan where plain `zai` is a key. */
export function modelProvider(
  candidate: Pick<EngineCandidate, "instanceId" | "driverKind"> & { models?: { options: ReadonlyArray<{ id: string; provider?: string }> } },
  model: string,
): string | undefined {
  if (!multiProviderEngine(candidate) || decodeInjectId(model)) return undefined;
  const match = /^([a-z0-9][\w-]*):[^:]/i.exec(model.trim());
  if (!match) return undefined;
  const listed = candidate.models?.options.find((option) => option.id === model)?.provider?.trim();
  return (listed || match[1]!).toLowerCase();
}

/** How one model on an engine is paid, when the model says: "local" for a
 * model this machine serves. Undefined when only the engine can tell. Any
 * provider on a multi-provider engine that is neither a flat plan nor local
 * is a plain API key (DeepInfra, OpenRouter), billed per token. */
export function modelBilling(candidate: Parameters<typeof modelProvider>[0], model: string): Billing | "local" | undefined {
  // An Ollama Cloud tag runs on ollama.com on a plan, even through a local host.
  if (decodeInjectId(model)) return isOllamaCloudModel(model) ? "subscription" : "local";
  const provider = modelProvider(candidate, model);
  if (!provider) return undefined;
  if (LOCAL_PROVIDERS.has(provider)) return isOllamaCloudModel(model) ? "subscription" : "local";
  return FLAT_PLAN_PROVIDERS.has(provider) ? "subscription" : "payPerUse";
}

/** This model on this engine is billed per token, though the engine is not. */
export const perTokenModel = (candidate: Parameters<typeof modelProvider>[0], model: string | undefined) =>
  Boolean(model) && modelBilling(candidate, model!) === "payPerUse";

/** The model an engine runs when a step names none: its default. Codex takes
 * its default from the person's own config.toml, which can point at another
 * host (`ollama-launch::glm-5.3-flash:cloud`, 2026-12-23): a step that asks
 * for the ChatGPT account then takes the account's first own model. */
export function accountModel(candidate: Pick<EngineCandidate, "driverKind" | "models">): string | undefined {
  const own = candidate.models.default || undefined;
  if (candidate.driverKind !== "codex" || !own?.includes("::")) return own;
  return candidate.models.options.find((option) => !option.id.includes("::"))?.id ?? own;
}

/** A model this machine serves: a local host's model (Ollama, LM Studio, ...)
 * picked on any engine, or a local provider on a multi-provider engine. */
export const localModel = (candidate: Parameters<typeof modelProvider>[0], model: string | undefined) =>
  Boolean(model) && modelBilling(candidate, model!) === "local";

function optionFor(candidate: EngineCandidate, tier?: Tier): EngineOption | undefined {
  const model = tier?.model
    ? candidate.models.options.find((option) => tier.model!.test(option.id))?.id
    : candidate.models.default;
  if (!model) return undefined;
  const paid = paidCandidate(candidate);
  const name = tier?.label ? `${tier.label} (${candidate.displayName})` : candidate.displayName;
  return {
    id: tier?.model ? `${candidate.instanceId}#${model}` : candidate.instanceId,
    label: paid ? `${name}, pay per token` : name,
    selection: { instanceId: candidate.instanceId, model },
    paid,
    delegates: candidate.capabilities?.agentsMcp === true,
  };
}

/** Every engine a bot can run on right now: Atomic Engine, then subscription
 * engines in preference order, then other engines, then pay-per-token ones. */
export function engineOptions(candidates: readonly EngineCandidate[]): EngineOption[] {
  const usable = candidates.filter((candidate) => ready(candidate) && candidate.capabilities?.chatOnly !== true);
  const out: EngineOption[] = [];
  const add = (option: EngineOption | undefined) => {
    if (option && !out.some((existing) => existing.id === option.id)) out.push(option);
  };
  for (const candidate of usable) if (candidate.instanceId === ATOMIC_ENGINE_INSTANCE) add(optionFor(candidate));
  for (const tier of SUBSCRIPTION_ORDER) {
    for (const candidate of usable) if (candidate.driverKind === tier.driverKind) add(optionFor(candidate, tier));
  }
  for (const candidate of usable) add(optionFor(candidate));
  const unpaid = out.filter((option) => !option.paid);
  return [...unpaid, ...out.filter((option) => option.paid)];
}

const matches = (option: EngineOption, tier: Tier, candidates: readonly EngineCandidate[]) => {
  const candidate = candidates.find((entry) => entry.instanceId === option.selection.instanceId);
  if (candidate?.driverKind !== tier.driverKind) return false;
  return tier.model ? tier.model.test(option.selection.model) : option.id === candidate.instanceId;
};

/** The engine a bot with this job gets. The orchestrator must be able to
 * delegate, so it never lands on an engine that cannot reach teammates. */
export function chooseEngine(intent: EngineIntent, candidates: readonly EngineCandidate[]): EngineOption | undefined {
  const options = engineOptions(candidates);
  if (intent === "orchestrator") {
    return options.find((option) => option.selection.instanceId === ATOMIC_ENGINE_INSTANCE) ??
      options.find((option) => option.delegates);
  }
  const general = options.filter((option) => option.selection.instanceId !== ATOMIC_ENGINE_INSTANCE);
  for (const tier of FIRST[intent]) {
    const hit = general.find((option) => !option.paid && matches(option, tier, candidates));
    if (hit) return hit;
  }
  return general[0] ?? options[0];
}

/** The engine for a bot the Chief creates without naming one: the workspace
 * default, unless that default bills per token. Then the bot gets the
 * subscription-first choice for its job among engines that report being
 * signed in. Nobody reviews this choice, so a default that is merely signed
 * out or unknown is kept rather than traded for a guess. */
export function newBotSelection(
  bot: { name: string; title: string; persona: string },
  fallback: ModelSelection,
  candidates: readonly EngineCandidate[],
): ModelSelection {
  const current = candidates.find((candidate) => candidate.instanceId === fallback.instanceId);
  if (!current || !paidCandidate(current)) return fallback;
  const signedIn = candidates.filter((candidate) => candidate.snapshot.authenticated === true);
  const choice = chooseEngine(engineIntent({ chiefOfStaff: false, ...bot }), signedIn);
  return choice && !choice.paid ? choice.selection : fallback;
}

/** A bot named after an engine runs on it: "Codex" on Codex, "Grok" on Grok.
 * Whole names only, so "Codex Reviewer" is an ordinary bot. */
const HARNESS_NAMES: Record<string, readonly string[]> = {
  codex: ["codex"],
  chatgpt: ["codex"],
  claude: ["claudeAgent"],
  grok: ["grokAgent"],
  kimi: ["kimiAgent"],
  gemini: ["antigravityAgent", "geminiAgent"],
  antigravity: ["antigravityAgent"],
  cursor: ["cursorAgent"],
  musecode: ["museCode"],
  hermes: ["hermesAgent"],
  qwen: ["qwenAgent"],
  opencode: ["opencodeGo"],
  mistral: ["mistral"],
  droid: ["droidAgent"],
  atomicengine: [ATOMIC_ENGINE_INSTANCE],
};

const harnessKey = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The drivers (or, for Atomic Engine, the instance) a bot's name asks for. */
export function harnessDrivers(name: string): readonly string[] | undefined {
  return HARNESS_NAMES[harnessKey(name)];
}

/** The engine a bot's name asks for, when that engine is here: signed in
 * first, else merely installed. */
export function harnessCandidate(name: string, candidates: readonly EngineCandidate[]): EngineCandidate | undefined {
  const drivers = harnessDrivers(name);
  if (!drivers) return undefined;
  const hits = drivers.flatMap((kind) => candidates.filter((candidate) =>
    (kind === ATOMIC_ENGINE_INSTANCE ? candidate.instanceId === ATOMIC_ENGINE_INSTANCE : candidate.driverKind === kind &&
      candidate.instanceId !== ATOMIC_ENGINE_INSTANCE) && Boolean(candidate.models.default)));
  return hits.find((candidate) => candidate.snapshot.authenticated === true) ??
    hits.find((candidate) => candidate.snapshot.state === "available");
}

export function harnessForName(name: string, candidates: readonly EngineCandidate[]): ModelSelection | undefined {
  const candidate = harnessCandidate(name, candidates);
  return candidate ? { instanceId: candidate.instanceId, model: candidate.models.default } : undefined;
}

/** The harness engine as an import-preview option. */
export function harnessOption(name: string, candidates: readonly EngineCandidate[]): EngineOption | undefined {
  const candidate = harnessCandidate(name, candidates);
  return candidate && optionFor(candidate);
}
