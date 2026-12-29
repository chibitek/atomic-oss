// How every list of engines names and orders them (docs/chibitek/engine-tiers.md,
// "Provider names"): the Classes & failover ladder dropdowns, the model
// picker's providers rail, Settings > AI & accounts > Subscriptions and a
// bot's model settings all read this, and the server sends the same label on
// every /api/instances row so the phone shows it too.
//
//   1. One clean name per entry: the brand a person recognizes ("Claude",
//      "ChatGPT", "Nous Research"), never a driver id or a repeated word.
//   2. A harness that reaches several companies (OpenCode, Hermes) is split
//      into one entry per host the person has a plan or key for ("OpenCode
//      Go", "OpenRouter", "Nous Research"), and each lists only its own models.
//      A ladder rung keeps naming the harness and the model; the model's host
//      says which entry shows it.
//   3. Two accounts of one provider are told apart by owner ("Claude ·
//      Company", "Claude · Personal"), or by their own names or emails when
//      both have the same owner. Three or more, or two that nothing tells
//      apart, keep what they have and the person is asked to name them.
//   4. Entries sit in five groups, in this order; within a group they are
//      alphabetical (Subscriptions follow SUBSCRIPTION_ORDER), and the ones
//      that cannot run now go to the bottom with the reason.
import type { EngineOwner } from "./personal-bot.ts";

export type EngineChoiceGroup = "subscriptions" | "flatPlans" | "apiKeys" | "local" | "atomic";
export const ENGINE_CHOICE_GROUPS: readonly EngineChoiceGroup[] = ["subscriptions", "flatPlans", "apiKeys", "local", "atomic"];

/** The parts of an engine instance the naming reads. /api/instances rows,
 * Settings' engine list and the server's own candidates all fit. */
export interface ChoiceEngine {
  instanceId: string;
  driverKind: string;
  displayName: string;
  owner?: EngineOwner;
  providerAccount?: { provider: string; label: string; kind: "apiKey" | "signIn" };
  /** The company connection's organisation, when the company set this engine up. */
  managed?: { organizationName: string };
  account?: { email?: string; organization?: string; method?: string };
  models: ReadonlyArray<{ id: string; provider?: string; custom?: boolean }>;
  /** It can take a turn now. Absent counts as yes. */
  available?: boolean;
  /** Why it cannot, in the person's language, shown beside the name. */
  reason?: string;
}

export interface EngineChoice {
  /** `instanceId`, or `instanceId` + NUL + host for one host of a harness. */
  key: string;
  instanceId: string;
  /** The host this entry stands for, on a harness that reaches several. */
  host?: string;
  brand: string;
  label: string;
  group: EngineChoiceGroup;
  available: boolean;
  reason?: string;
  /** The models this entry hosts, in the engine's own order. */
  models: string[];
  /** The account has no name of its own and nothing else tells it apart
   * from another account of the same provider. */
  needsName: boolean;
}

interface Brand { key: string; name: string; group: EngineChoiceGroup }

/** Subscriptions in the order Settings lists them; the rest follow, alphabetical. */
export const SUBSCRIPTION_ORDER = ["claude", "chatgpt", "gemini", "grok", "github-copilot", "kimi", "qwen", "cursor", "muse-code", "nous", "mistral-vibe", "minimax-plan", "zai-coding-plan"] as const;

const sub = (key: string, name: string): Brand => ({ key, name, group: "subscriptions" });
const DRIVER_BRANDS: Readonly<Record<string, Brand>> = {
  claudeAgent: sub("claude", "Claude"),
  codex: sub("chatgpt", "ChatGPT"),
  antigravityAgent: sub("gemini", "Gemini"),
  geminiAgent: sub("gemini", "Gemini"),
  grokAgent: sub("grok", "Grok"),
  kimiAgent: sub("kimi", "Kimi"),
  qwenAgent: sub("qwen", "Qwen"),
  cursorAgent: sub("cursor", "Cursor"),
  // Not "meta": that key is the pay-per-use Meta Muse API account.
  museCode: sub("muse-code", "Muse Code"),
  vibeAgent: sub("mistral-vibe", "Mistral Vibe"),
  ollamaCloud: { key: "ollama-cloud", name: "Ollama Cloud", group: "flatPlans" },
  opencodeGo: { key: "opencode", name: "OpenCode", group: "flatPlans" },
  grok: { key: "xai", name: "xAI", group: "apiKeys" },
  mistral: { key: "mistral", name: "Mistral", group: "apiKeys" },
  minimax: { key: "minimax", name: "MiniMax", group: "apiKeys" },
  appleIntelligence: { key: "apple-intelligence", name: "Apple Intelligence", group: "local" },
  hermesAgent: { key: "hermes", name: "Hermes", group: "atomic" },
  piAgent: { key: "pi", name: "pi", group: "atomic" },
  droidAgent: { key: "droid", name: "Droid", group: "atomic" },
};

/** Account providers (shared/provider-accounts.ts) whose brand differs from their driver's. */
const ACCOUNT_BRANDS: Readonly<Record<string, Brand>> = {
  anthropic: { key: "anthropic", name: "Anthropic", group: "apiKeys" },
  openai: { key: "openai", name: "OpenAI", group: "apiKeys" },
  meta: { key: "meta", name: "Meta Muse", group: "apiKeys" },
  perplexity: { key: "perplexity", name: "Perplexity", group: "apiKeys" },
  qwenCodingPlan: sub("qwen", "Qwen"),
  minimaxPlan: sub("minimax-plan", "MiniMax"),
  xai: { key: "xai", name: "xAI", group: "apiKeys" },
  mistral: { key: "mistral", name: "Mistral", group: "apiKeys" },
  ollamaCloud: { key: "ollama-cloud", name: "Ollama Cloud", group: "flatPlans" },
  opencodeGo: { key: "opencode-go", name: "OpenCode Go", group: "flatPlans" },
  droid: { key: "droid", name: "Droid", group: "atomic" },
  githubCopilot: sub("github-copilot", "GitHub Copilot"),
  openrouter: { key: "openrouter", name: "OpenRouter", group: "apiKeys" },
  huggingface: { key: "huggingface", name: "Hugging Face", group: "apiKeys" },
  deepseek: { key: "deepseek", name: "DeepSeek", group: "apiKeys" },
  together: { key: "together", name: "Together AI", group: "apiKeys" },
  fireworks: { key: "fireworks", name: "Fireworks AI", group: "apiKeys" },
  groq: { key: "groq", name: "Groq", group: "apiKeys" },
  cerebras: { key: "cerebras", name: "Cerebras", group: "apiKeys" },
  bedrock: { key: "bedrock", name: "Amazon Bedrock", group: "apiKeys" },
  azureOpenai: { key: "azure-openai", name: "Azure OpenAI", group: "apiKeys" },
  vertexAi: { key: "vertex-ai", name: "Google Vertex AI", group: "apiKeys" },
  abliteration: { key: "abliteration", name: "Abliteration", group: "apiKeys" },
};

/** Hosts a harness reaches, by the id it prefixes its models with. */
const HOST_BRANDS: Readonly<Record<string, Brand>> = {
  nous: sub("nous", "Nous Research"),
  opencode: { key: "opencode-zen", name: "OpenCode Zen", group: "flatPlans" },
  "opencode-go": { key: "opencode-go", name: "OpenCode Go", group: "flatPlans" },
  "ollama-cloud": { key: "ollama-cloud", name: "Ollama Cloud", group: "flatPlans" },
  ollamacloud: { key: "ollama-cloud", name: "Ollama Cloud", group: "flatPlans" },
  openrouter: { key: "openrouter", name: "OpenRouter", group: "apiKeys" },
  openai: { key: "openai", name: "OpenAI", group: "apiKeys" },
  anthropic: { key: "anthropic", name: "Anthropic", group: "apiKeys" },
  google: { key: "google", name: "Google", group: "apiKeys" },
  xai: { key: "xai", name: "xAI", group: "apiKeys" },
  mistral: { key: "mistral", name: "Mistral", group: "apiKeys" },
  deepseek: { key: "deepseek", name: "DeepSeek", group: "apiKeys" },
  groq: { key: "groq", name: "Groq", group: "apiKeys" },
  deepinfra: { key: "deepinfra", name: "DeepInfra", group: "apiKeys" },
  zai: { key: "zai", name: "Z.ai", group: "apiKeys" },
  "zai-coding-plan": sub("zai-coding-plan", "Z.ai GLM"),
  moonshotai: { key: "moonshot", name: "Moonshot", group: "apiKeys" },
  "github-copilot": { key: "github-copilot", name: "GitHub Copilot", group: "subscriptions" },
  abliteration: { key: "abliteration", name: "Abliteration", group: "apiKeys" },
};

/** Local model servers (server/drivers/local-inject.ts LOCAL_HOSTS). */
const LOCAL_HOST_NAMES: Readonly<Record<string, string>> = {
  ollama: "Ollama", local_ollama: "Ollama", lmstudio: "LM Studio", omlx: "oMLX", exo: "EXO", unsloth: "Unsloth", unsloth_api: "Unsloth",
};

/** Drivers whose models come from several companies: each host is its own entry. */
const MULTI_HOST_DRIVERS = new Set(["opencodeGo", "hermesAgent"]);

/** The Atomic Engine's instance id. */
export const ATOMIC_ENGINE_ID = "atomic-engine";

/** The names drivers give an engine before anyone names it. Never a name of the person's own. */
const DEFAULT_NAMES = [
  "antigravity", "apple intelligence (on this mac)", "apple intelligence", "atomic engine", "chatgpt / codex", "chatgpt (codex)", "claude", "codex",
  "cursor", "custom (acp)", "droid", "factory droid", "gemini", "google gemini", "grok (api)", "grok", "hermes", "kimi", "kimi code", "minimax (api)",
  "mistral (api)", "mistral vibe", "muse code", "ollama cloud", "openai-compatible (ollama by default)", "openai-compatible", "openai-compatible endpoint", "opencode",
  "opencode go", "qwen", "qwen (local)", "pi",
];

const titleCase = (value: string) => value.replace(/(^|[\s_-])(\p{L})/gu, (_match, lead: string, letter: string) => `${lead === "_" || lead === "-" ? " " : lead}${letter.toUpperCase()}`);

/** The host a model of this engine runs on, or undefined when the engine
 * itself is the only host. Local model servers are `local:<id>`. */
export function modelHost(driverKind: string, option: { id: string; provider?: string }): string | undefined {
  const inject = option.id.indexOf("::");
  if (inject > 0 && LOCAL_HOST_NAMES[option.id.slice(0, inject)]) return `local:${option.id.slice(0, inject)}`;
  if (!MULTI_HOST_DRIVERS.has(driverKind)) return undefined;
  if (driverKind === "opencodeGo") {
    const slash = option.id.indexOf("/");
    return slash > 0 ? option.id.slice(0, slash).toLowerCase() : undefined;
  }
  // Hermes: ACP ids are `<provider>:<model>`; its config default carries the provider.
  if (option.provider) return option.provider.toLowerCase();
  const colon = /^([a-z0-9_-]+):(?!:)/i.exec(option.id);
  return colon && colon[1]!.toLowerCase() !== "custom" ? colon[1]!.toLowerCase() : undefined;
}

function hostBrand(host: string): Brand {
  if (host.startsWith("local:")) {
    const id = host.slice("local:".length);
    const name = LOCAL_HOST_NAMES[id] ?? titleCase(id);
    return { key: `local:${name.toLowerCase()}`, name, group: "local" };
  }
  return HOST_BRANDS[host] ?? { key: host, name: titleCase(host), group: "apiKeys" };
}

/** What a ladder rung that names a driver, not an account, is called:
 * its model's host ("OpenRouter"), else the driver's brand ("Claude"). */
export function driverEntryName(driverKind: string, model?: string): string {
  const host = model ? modelHost(driverKind, { id: model }) : undefined;
  return host ? hostBrand(host).name : engineBrand({ instanceId: driverKind, driverKind, displayName: "" }).name;
}

const generic = (value: string) => !value.trim() || DEFAULT_NAMES.includes(value.trim().toLowerCase());

/** The brand of the whole engine (or of what remains of a harness once its hosts are split off). */
export function engineBrand(engine: Pick<ChoiceEngine, "instanceId" | "driverKind" | "displayName" | "providerAccount" | "managed" | "account">): Brand {
  const account = engine.providerAccount;
  if (account) {
    const known = ACCOUNT_BRANDS[account.provider];
    if (known) return known;
    const fromDriver = DRIVER_BRANDS[engine.driverKind];
    if (account.kind === "signIn" && fromDriver) return fromDriver;
    const name = account.label.replace(/\s+(API|subscription)$/i, "").trim() || account.label;
    return { key: account.provider.toLowerCase(), name, group: account.kind === "apiKey" ? "apiKeys" : "subscriptions" };
  }
  if (engine.driverKind === "claudeAgent" && engine.account?.method === "api-key") return ACCOUNT_BRANDS.anthropic!;
  if (engine.driverKind === "openai-compat") {
    const name = engine.managed?.organizationName?.trim() || (generic(engine.displayName) ? "OpenAI-compatible endpoint" : engine.displayName.trim());
    return { key: `endpoint:${name.toLowerCase()}`, name, group: "flatPlans" };
  }
  if (["customAcp", "atomicEngine"].includes(engine.driverKind)) {
    if (engine.instanceId === ATOMIC_ENGINE_ID || /^atomic engine$/i.test(engine.displayName.trim())) return { key: "atomic-engine", name: "Atomic Engine", group: "atomic" };
    const name = generic(engine.displayName) ? "Custom agent" : engine.displayName.trim();
    return { key: `custom:${name.toLowerCase()}`, name, group: "atomic" };
  }
  const known = DRIVER_BRANDS[engine.driverKind];
  if (known) return known;
  const name = engine.displayName.trim() || titleCase(engine.driverKind);
  return { key: `driver:${engine.driverKind}`, name, group: "atomic" };
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The person's own name for an account: its display name with the brand,
 * the driver's default name and words like "subscription" taken out. */
export function personGivenName(engine: Pick<ChoiceEngine, "displayName" | "providerAccount">, brand: string): string | undefined {
  const raw = engine.displayName.trim();
  if (!raw || generic(raw)) return undefined;
  const words = [brand, engine.providerAccount?.label ?? "", ...DEFAULT_NAMES, "subscription", "account", "api", "plan", "login", "key"]
    .filter(Boolean).map(escape).sort((a, b) => b.length - a.length);
  const rest = raw.replace(new RegExp(`(?:^|\\b)(?:${words.join("|")})(?:\\b|$)`, "gi"), " ")
    .replace(/[()[\]·:,|/–—-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!rest || rest.length > 40) return undefined;
  return rest;
}

interface Draft {
  key: string;
  engine: ChoiceEngine;
  host?: string;
  brand: Brand;
  models: string[];
  available: boolean;
  reason?: string;
}

/** Split engines into entries: one per engine, plus one per host a
 * multi-company harness reaches and one per local model server an engine
 * runs models on. */
function drafts(engines: readonly ChoiceEngine[]): Draft[] {
  const out: Draft[] = [];
  for (const engine of engines) {
    const available = engine.available !== false;
    const base: Draft = { key: engine.instanceId, engine, brand: engineBrand(engine), models: [], available, ...(engine.reason ? { reason: engine.reason } : {}) };
    const hosts = new Map<string, Draft>();
    for (const option of engine.models) {
      const host = modelHost(engine.driverKind, option);
      // The account's own plan (an OpenCode Go key's Go models) is the engine itself.
      if (!host || hostBrand(host).key === base.brand.key) { base.models.push(option.id); continue; }
      let draft = hosts.get(host);
      if (!draft) {
        draft = { key: `${engine.instanceId}\u0000${host}`, engine, host, brand: hostBrand(host), models: [], available, ...(engine.reason ? { reason: engine.reason } : {}) };
        hosts.set(host, draft);
      }
      draft.models.push(option.id);
    }
    // Keep the harness's own entry when nothing else is left of it: an engine
    // with no models yet, or one that hosts models of its own.
    if (base.models.length > 0 || hosts.size === 0) out.push(base);
    out.push(...hosts.values());
  }
  return out;
}

/** The harness that runs a host's models ("OpenCode", "Hermes", "Atomic Engine"). */
const runnerName = (engine: ChoiceEngine) => DRIVER_BRANDS[engine.driverKind]?.name ?? engineBrand(engine).name;

const ownerTag = (owner: EngineOwner | undefined) => owner === "personal" ? "Personal" : owner === "company" ? "Company" : undefined;

/** Every entry, named, grouped and ordered (see the file comment). `keep`
 * lists entry keys that must stay even when they would be folded away (a
 * ladder rung that names them). */
export function engineChoices(engines: readonly ChoiceEngine[], options: { keep?: ReadonlySet<string> } = {}): EngineChoice[] {
  let all = drafts(engines);
  // A plan the harness reaches through its own login that is also added as
  // an account of the same harness (OpenCode signed in to Go, and an OpenCode
  // Go key) is one plan: the account's entry runs the same models.
  all = all.filter((draft) => !draft.host || options.keep?.has(draft.key) || !all.some((other) => !other.host && other.available
    && other.brand.key === draft.brand.key && other.engine.driverKind === draft.engine.driverKind && other.engine.owner === draft.engine.owner));
  // An engine that cannot run and has no name of its own adds nothing beside
  // a working account of the same provider (an empty Ollama Cloud slot next
  // to the keyed one).
  all = all.filter((draft) => draft.available || options.keep?.has(draft.key) || personGivenName(draft.engine, draft.brand.name) !== undefined
    || !all.some((other) => other !== draft && other.available && other.brand.key === draft.brand.key));
  // Accounts are compared within one brand on one kind of runner: Ollama
  // Cloud's own engine and Ollama Cloud through OpenCode are two routes, not
  // two accounts (the runner's name tells those apart, below).
  const byBrand = new Map<string, Draft[]>();
  for (const draft of all) {
    const key = `${draft.brand.key}|${draft.host ? runnerName(draft.engine) : ""}`;
    byBrand.set(key, [...(byBrand.get(key) ?? []), draft]);
  }
  const named = new Map<Draft, { label: string; needsName: boolean }>();
  for (const group of byBrand.values()) {
    const accounts = [...new Map(group.map((draft) => [draft.engine.instanceId, draft])).values()];
    if (accounts.length === 1) {
      for (const draft of group) named.set(draft, { label: draft.brand.name, needsName: false });
      continue;
    }
    const facts = new Map(accounts.map((draft) => [draft.engine.instanceId, {
      own: personGivenName(draft.engine, draft.brand.name),
      email: draft.engine.account?.email?.trim() || undefined,
      owner: ownerTag(draft.engine.owner),
    }]));
    const list = [...facts.values()];
    const twoOwners = accounts.length === 2 && list[0]!.owner && list[1]!.owner && list[0]!.owner !== list[1]!.owner;
    const tags = new Map<string, { tag?: string; needsName: boolean }>();
    for (const [instanceId, fact] of facts) {
      if (twoOwners) { tags.set(instanceId, { tag: fact.owner, needsName: false }); continue; }
      tags.set(instanceId, { tag: fact.own ?? fact.email ?? fact.owner, needsName: accounts.length >= 3 ? fact.own === undefined : false });
    }
    // Two of the same owner that nothing tells apart: ask for names too.
    if (accounts.length === 2 && !twoOwners) {
      const [a, b] = [...tags.values()];
      if (!a!.tag || !b!.tag || a!.tag.toLowerCase() === b!.tag.toLowerCase()) {
        for (const [instanceId, tag] of tags) tags.set(instanceId, { ...tag, needsName: facts.get(instanceId)!.own === undefined });
      }
    }
    for (const draft of group) {
      const tag = tags.get(draft.engine.instanceId)!;
      named.set(draft, { label: tag.tag && tag.tag.toLowerCase() !== draft.brand.name.toLowerCase() ? `${draft.brand.name} · ${tag.tag}` : draft.brand.name, needsName: tag.needsName });
    }
  }
  // The same name twice (one host through two harnesses): say which runs it.
  const counts = new Map<string, number>();
  for (const draft of all) counts.set(named.get(draft)!.label, (counts.get(named.get(draft)!.label) ?? 0) + 1);
  const choices = all.map((draft): EngineChoice => {
    const { label, needsName } = named.get(draft)!;
    const runner = draft.host ? runnerName(draft.engine) : undefined;
    return {
      key: draft.key, instanceId: draft.engine.instanceId, ...(draft.host ? { host: draft.host } : {}), brand: draft.brand.name,
      label: (counts.get(label) ?? 0) > 1 && runner && runner !== draft.brand.name ? `${label} (${runner})` : label,
      group: draft.brand.group, available: draft.available, ...(draft.reason ? { reason: draft.reason } : {}), models: draft.models, needsName,
    };
  });
  const brandKey = new Map(all.map((draft) => [draft.key, draft.brand.key]));
  const rank = (choice: EngineChoice) => {
    if (choice.group !== "subscriptions") return 0;
    const at = (SUBSCRIPTION_ORDER as readonly string[]).indexOf(brandKey.get(choice.key) ?? "");
    return at < 0 ? SUBSCRIPTION_ORDER.length : at;
  };
  return [...choices].sort((a, b) =>
    ENGINE_CHOICE_GROUPS.indexOf(a.group) - ENGINE_CHOICE_GROUPS.indexOf(b.group)
    || Number(b.available) - Number(a.available)
    || rank(a) - rank(b)
    || a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
}

/** The entries under each group heading, empty groups left out. */
export function groupEngineChoices(choices: readonly EngineChoice[]): Array<{ group: EngineChoiceGroup; choices: EngineChoice[] }> {
  return ENGINE_CHOICE_GROUPS.map((group) => ({ group, choices: choices.filter((choice) => choice.group === group) }))
    .filter((section) => section.choices.length > 0);
}

/** The entry that shows a ladder rung or a bot's model: the host entry of
 * that model on that engine, else the engine's own entry, else any entry of
 * that engine. */
export function choiceFor(choices: readonly EngineChoice[], engine: { driverKind: string; instanceId: string } | undefined, instanceId: string, model?: string): EngineChoice | undefined {
  const mine = choices.filter((choice) => choice.instanceId === instanceId);
  if (model) {
    const holding = mine.find((choice) => choice.models.some((id) => id.toLowerCase() === model.toLowerCase()));
    if (holding) return holding;
    const host = engine ? modelHost(engine.driverKind, { id: model }) : undefined;
    if (host) {
      const byHost = mine.find((choice) => choice.host === host);
      if (byHost) return byHost;
    }
  }
  return mine.find((choice) => !choice.host) ?? mine[0];
}

/** Back to "any account of this provider": the rung names the driver again
 * (a ladder rung may name a driver kind), keeping the rung's model when the
 * driver still offers it. When that exact route is already on the ladder,
 * the driver's first model no rung uses takes its place; undefined when no
 * free route is left, which leaves the rung unchanged. */
export function anyAccountEntry(
  entry: { engine: string; model?: string },
  engine: { driverKind: string; models: ReadonlyArray<{ id: string }> } | undefined,
  others: ReadonlyArray<{ engine: string; model?: string }>,
): { engine: string; model?: string } | undefined {
  if (!engine) return undefined;
  const used = (model: string | undefined) => others.some((other) => other.engine === engine.driverKind && other.model === model);
  const keep = entry.model && engine.models.some((model) => model.id === entry.model) ? entry.model : undefined;
  if (!used(keep)) return keep ? { engine: engine.driverKind, model: keep } : { engine: engine.driverKind };
  const alternate = engine.models.map((model) => model.id).find((id) => !used(id));
  return alternate ? { engine: engine.driverKind, model: alternate } : undefined;
}

/** A rung's account choice: "default" is one account of the provider,
 * "any" every account of it, "subscription" every plan of any provider
 * that serves the rung's model (`model` is the one shown, the engine's
 * default when the rung names none). Undefined when anyAccountEntry finds
 * no free route. */
export function accountChoiceEntry(
  kind: "default" | "any" | "subscription",
  entry: { engine: string; model?: string },
  engine: { driverKind: string; models: ReadonlyArray<{ id: string }> } | undefined,
  others: ReadonlyArray<{ engine: string; model?: string }>,
  model: string,
): { engine: string; model?: string; anyAccount?: true; anySubscription?: true } | undefined {
  const next = anyAccountEntry(entry, engine, others);
  if (!next || kind === "default") return next;
  if (kind === "any") return { ...next, anyAccount: true };
  const named = next.model ?? model;
  return named ? { ...next, model: named, anySubscription: true } : next;
}

/** Providers with accounts the person should name: brand and how many accounts it has. */
export function accountsToName(choices: readonly EngineChoice[]): Array<{ brand: string; count: number }> {
  const out = new Map<string, Set<string>>();
  for (const choice of choices) {
    if (!choice.needsName) continue;
    out.set(choice.brand, out.get(choice.brand) ?? new Set());
  }
  for (const choice of choices) out.get(choice.brand)?.add(choice.instanceId);
  return [...out].map(([brand, ids]) => ({ brand, count: ids.size }));
}

/** One engine's name wherever a single name is shown (the server's
 * /api/instances `label`, the picker's rail, a bot's model line): its own
 * entry's label, else its first host entry's. */
export function engineLabels(engines: readonly ChoiceEngine[]): Map<string, string> {
  const choices = engineChoices(engines, { keep: new Set(engines.map((engine) => engine.instanceId)) });
  const out = new Map<string, string>();
  for (const choice of choices) if (!choice.host) out.set(choice.instanceId, choice.label);
  for (const choice of choices) if (!out.has(choice.instanceId)) out.set(choice.instanceId, choice.label);
  return out;
}

/** An /api/instances row (or the server's own description of one) as the naming reads it. */
export function choiceEngineOf(instance: {
  instanceId: string; driverKind: string; displayName?: string; owner?: EngineOwner;
  providerAccount?: ChoiceEngine["providerAccount"]; managed?: ChoiceEngine["managed"];
  snapshot: { state: string; authenticated?: boolean; reason?: string; account?: ChoiceEngine["account"] };
  models: { options: ReadonlyArray<{ id: string; provider?: string; custom?: boolean }> };
}): ChoiceEngine {
  const available = instance.snapshot.state === "available" && instance.snapshot.authenticated !== false;
  return {
    instanceId: instance.instanceId, driverKind: instance.driverKind, displayName: instance.displayName ?? instance.instanceId,
    ...(instance.owner ? { owner: instance.owner } : {}), ...(instance.providerAccount ? { providerAccount: instance.providerAccount } : {}),
    ...(instance.managed ? { managed: instance.managed } : {}), ...(instance.snapshot.account ? { account: instance.snapshot.account } : {}),
    models: instance.models.options, available,
  };
}

// ── Nous Research through Hermes ─────────────────────────────────────────

/** A Hermes engine signed in to Nous Portal: it lists models Nous serves. */
export function isNousPortal(driverKind: string, options: ReadonlyArray<{ id: string; provider?: string }>): boolean {
  return hermesServesHost(driverKind, options, "nous");
}

/** A Hermes that lists models from this host: Nous Portal (`nous`) or the
 * Z.ai GLM Coding Plan (`zai-coding-plan`). */
export function hermesServesHost(driverKind: string, options: ReadonlyArray<{ id: string; provider?: string }>, host: string): boolean {
  return driverKind === "hermesAgent" && options.some((option) => modelHost(driverKind, option) === host);
}
