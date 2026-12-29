// Local mode (docs/chibitek/engine-tiers.md, "Pay-per-use notice"). When
// every subscription that could serve a turn is resting, the person may
// choose "Use local models (free)" instead of pay-per-use keys
// (PayPerUseEpisodes.useLocal). Until a subscription is back, a turn Atomic
// would have placed on an API key runs on a model this machine serves.
//
// Three parts, each pure where it can be:
//   - discovery: what Ollama (and LM Studio, when it runs) has installed that
//     can chat, with its size, what it can do and whether it is loaded
//     (ollamaChatModels, lmStudioChatModels, LocalModelInventory);
//   - the choice of model: the largest one whose weights and KV cache fit the
//     share of memory local models may use (chooseLocalModel);
//   - the choice of engine to run it on: one that lists the model among its
//     local rows (mergeLocalInject) and can serve this bot (localEngineFor).
// The person chose local mode, so unlike automatic failover it applies to
// every tier, Engineering included.
import type { BotTier } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { supportsWorkspaceFiles } from "./workspace.ts";
import { anthropicBaseUrl, decodeInjectId, encodeInjectId, hostApiKey, probedLocalHost, type LocalHost } from "./drivers/local-inject.ts";
import { ollamaServedWindow } from "./drivers/hermes-context-floor.ts";
import { canDriveComputer, type LadderContext } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { isOllamaCloudModel } from "../shared/local-models.ts";
import { ASSUMED_CONTEXT_TOKENS, footprintBytes, GB, kvElementsPerToken, memoryBudget, PRESSURE_STEPS, type MemoryInfo } from "./local-model-memory.ts";
import { localModelSettings } from "./local-model-settings.ts";

import { machineMemory } from "./local-model-memory.ts";
export { machineMemory };

/** One installed model a local host can run. */
export interface LocalModel {
  /** The inject id engines list it under (`ollama::qwen3:8b`). */
  id: string;
  /** Bytes on disk: the weights. Unknown for an LM Studio that predates /api/v1/models. */
  sizeBytes?: number;
  /** The window Atomic asks the server for (Atomic Engine sends the Modelfile's
   * num_ctx, else the model's own window); the picker assumes ASSUMED_CONTEXT_TOKENS when unknown. */
  contextTokens?: number;
  /** K and V elements one token adds to the KV cache, when /api/show lists the architecture. */
  kvElementsPerToken?: number;
  /** Bytes the server holds for it right now (Ollama's /api/ps `size`). */
  loadedBytes?: number;
  /** In memory right now: no load time, no extra memory. */
  loaded: boolean;
  /** Ollama's words: "completion", "tools", "vision", "thinking", ... */
  capabilities: readonly string[];
}

/** What the turn asks of the model. */
export interface LocalNeeds {
  /** The bot acts through tools (every Atomic bot does). */
  tools: boolean;
  /** The turn carries images. */
  vision: boolean;
}

export type LocalChoice = { id: string; reason: string } | { id?: undefined; reason: string };

// ── discovery ────────────────────────────────────────────────────────────

/** Models that turn text into vectors: they cannot hold a conversation. */
const EMBEDDING = /embed|(?:^|[/:_-])bge-|nomic-|all-minilm|(?:^|[/:_-])(?:e5|gte)-|rerank/i;


const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;

const records = (payload: unknown, key: "models" | "data"): Record<string, unknown>[] => {
  const list = payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
};

const rowName = (row: Record<string, unknown>): string | undefined =>
  typeof row.name === "string" && row.name ? row.name : typeof row.model === "string" && row.model ? row.model : undefined;

/** The chat models among Ollama's installed ones: `tags` is GET /api/tags,
 * `ps` GET /api/ps, and `shows` POST /api/show per model name. Ollama Cloud
 * rows and embedding models are left out, and so is any model whose details
 * list capabilities without "completion". A model whose details are missing
 * (an old Ollama, a failed lookup) is kept as a plain chat model: nothing
 * says it can use tools or see images, and its memory is sized by a bound. */
export function ollamaChatModels(tags: unknown, ps: unknown, shows: ReadonlyMap<string, unknown>, hostId = "ollama"): LocalModel[] {
  const loadedBytes = new Map<string, number | undefined>();
  for (const row of records(ps, "models")) {
    const name = rowName(row);
    if (name) loadedBytes.set(name, typeof row.size === "number" && Number.isFinite(row.size) && row.size > 0 ? row.size : undefined);
  }
  const out: LocalModel[] = [];
  for (const row of records(tags, "models")) {
    const name = rowName(row);
    if (!name || isOllamaCloudModel({ ...row, name }) || EMBEDDING.test(name)) continue;
    const show = shows.get(name);
    const listed = show && typeof show === "object" ? stringList((show as { capabilities?: unknown }).capabilities) : undefined;
    if (listed && !listed.includes("completion")) continue;
    const size = typeof row.size === "number" && Number.isFinite(row.size) && row.size > 0 ? row.size : undefined;
    const window = ollamaServedWindow(show);
    const kv = kvElementsPerToken(show && typeof show === "object" ? (show as { model_info?: unknown }).model_info : undefined);
    const held = loadedBytes.get(name);
    out.push({ id: encodeInjectId(hostId, name), ...(size ? { sizeBytes: size } : {}), loaded: loadedBytes.has(name),
      capabilities: listed ?? ["completion"], ...(window ? { contextTokens: window } : {}),
      ...(kv ? { kvElementsPerToken: kv } : {}), ...(held ? { loadedBytes: held } : {}) });
  }
  return out;
}

/** LM Studio's GET /api/v0/models: `type` is "llm", "vlm" (sees images) or
 * "embeddings"; `capabilities` lists "tool_use" for a model trained on tools. */
export function lmStudioChatModels(payload: unknown, hostId = "lmstudio"): LocalModel[] {
  return records(payload, "data").flatMap((row) => {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id || (row.type !== "llm" && row.type !== "vlm") || EMBEDDING.test(id)) return [];
    const capabilities = ["completion", ...(row.type === "vlm" ? ["vision"] : []),
      ...((stringList(row.capabilities) ?? []).includes("tool_use") ? ["tools"] : [])];
    return [{ id: encodeInjectId(hostId, id), loaded: row.state === "loaded", capabilities }];
  });
}

/** LM Studio's GET /api/v1/models (0.4 and later): `type` is "llm" or
 * "embedding", `size_bytes` is the weights, and a loaded model lists its
 * instances with the context they were loaded at. */
export function lmStudioV1ChatModels(payload: unknown, hostId = "lmstudio"): LocalModel[] {
  const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);
  return records(payload, "models").flatMap((row) => {
    const id = typeof row.key === "string" ? row.key : "";
    if (!id || row.type !== "llm" || EMBEDDING.test(id)) return [];
    const caps = row.capabilities && typeof row.capabilities === "object" ? row.capabilities as Record<string, unknown> : {};
    const instances = Array.isArray(row.loaded_instances) ? row.loaded_instances : [];
    const config = instances[0] && typeof instances[0] === "object" ? (instances[0] as { config?: Record<string, unknown> }).config : undefined;
    const size = positive(row.size_bytes);
    const max = positive(row.max_context_length);
    const window = positive(config?.context_length) ?? (max ? Math.min(max, ASSUMED_CONTEXT_TOKENS) : undefined);
    return [{ id: encodeInjectId(hostId, id), ...(size ? { sizeBytes: size } : {}), loaded: instances.length > 0,
      capabilities: ["completion", ...(caps.vision === true ? ["vision"] : []), ...(caps.trained_for_tool_use === true ? ["tools"] : [])],
      ...(window ? { contextTokens: window } : {}) }];
  });
}

async function hostJson(host: LocalHost, path: string, fetchImpl: typeof fetch, body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  timer.unref?.();
  try {
    const response = await fetchImpl(`${anthropicBaseUrl(host)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${hostApiKey(host)}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The local models this machine serves, as last read. Turns choose
 * synchronously from `current()`; `refresh()` reads Ollama and LM Studio
 * again. Ollama's details per model are kept by name and digest, so a
 * refresh only asks about models that are new or changed. */
export class LocalModelInventory {
  private models: LocalModel[] = [];
  private readAt = 0;
  private inflight: Promise<LocalModel[]> | undefined;
  private readonly shows = new Map<string, unknown>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(fetchImpl: typeof fetch = fetch, now: () => number = () => Date.now()) {
    this.fetchImpl = fetchImpl;
    this.now = now;
  }

  current(): readonly LocalModel[] {
    return this.models;
  }

  stale(maxAgeMs = 60_000): boolean {
    return this.now() - this.readAt > maxAgeMs;
  }

  refresh(): Promise<LocalModel[]> {
    this.inflight ??= this.read().finally(() => (this.inflight = undefined));
    return this.inflight;
  }

  private async read(): Promise<LocalModel[]> {
    const found: LocalModel[] = [];
    const ollama = probedLocalHost("ollama");
    if (ollama) {
      const [tags, ps] = await Promise.all([hostJson(ollama, "/api/tags", this.fetchImpl), hostJson(ollama, "/api/ps", this.fetchImpl)]);
      const shows = new Map<string, unknown>();
      await Promise.all(records(tags, "models").map(async (row) => {
        const name = rowName(row);
        if (!name || isOllamaCloudModel({ ...row, name }) || EMBEDDING.test(name)) return;
        const key = `${name}@${typeof row.digest === "string" ? row.digest : ""}`;
        if (!this.shows.has(key)) {
          const show = await hostJson(ollama, "/api/show", this.fetchImpl, { model: name });
          if (show !== undefined) this.shows.set(key, show);
        }
        if (this.shows.has(key)) shows.set(name, this.shows.get(key));
      }));
      found.push(...ollamaChatModels(tags, ps, shows, ollama.id));
    }
    const lmStudio = probedLocalHost("lmstudio");
    if (lmStudio) {
      const current = await hostJson(lmStudio, "/api/v1/models", this.fetchImpl);
      found.push(...(current !== undefined ? lmStudioV1ChatModels(current, lmStudio.id)
        : lmStudioChatModels(await hostJson(lmStudio, "/api/v0/models", this.fetchImpl), lmStudio.id)));
    }
    this.models = found;
    this.readAt = this.now();
    return found;
  }
}

// ── the choice of model ─────────────────────────────────────────────────

/** Models built for code. Engineering asks for one. */
const CODING = /cod(?:er|ing|estral)|devstral|starcoder|codellama|codegemma/i;
/** Models tuned for one field (medicine, maths, safety filters): never picked
 * for general work. The default denylist; chooseLocalModel takes another. */
export const LOCAL_MODEL_DENYLIST = /medgemma|meditron|biomistral|mathstral|llama-?guard|shieldgemma|guardian/i;

const modelName = (model: LocalModel) => decodeInjectId(model.id)?.model ?? model.id;
const hostOf = (model: LocalModel) => decodeInjectId(model.id)?.host;
const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`;

/** The local model for one turn: the largest installed model that does the
 * job and fits. It must chat, use tools when the bot does, and see images when
 * the turn has them; a denylisted specialist is never chosen. It fits when its
 * weights plus KV cache at the window Atomic asks for come to no more than 60%
 * of total memory (50% when `runsOtherServices`), counting what models on other
 * servers already hold. A model with no known size, or one that loads at under
 * half its listed size, cannot be checked and is skipped; a loaded model counts
 * at least what the server holds for it. Engineering takes a coding model and
 * nothing else; other jobs prefer a general model, then a coding one. Each
 * level of memory pressure steps one model down the list. Never a cloud model:
 * discovery leaves them out. Undefined, with the reason, when nothing fits. */
export function chooseLocalModel(input: {
  models: readonly LocalModel[];
  tier: BotTier;
  needs: LocalNeeds;
  memory: MemoryInfo;
  runsOtherServices?: boolean;
  modelId?: string;
  denylist?: RegExp;
}): LocalChoice {
  const { models, tier, needs, memory, runsOtherServices = false, denylist = LOCAL_MODEL_DENYLIST } = input;
  const capable = models.filter((model) => model.capabilities.includes("completion") &&
    (!needs.tools || model.capabilities.includes("tools")) && (!needs.vision || model.capabilities.includes("vision")));
  const wanted = [needs.tools ? "tools" : "", needs.vision ? "images" : ""].filter(Boolean).join(" and ");
  if (!models.length) return { reason: "no local chat model is installed" };
  if (!capable.length) return { reason: `no installed local model can chat${wanted ? ` with ${wanted}` : ""}` };
  const general = capable.filter((model) => !denylist.test(modelName(model)));
  if (!general.length) return { reason: "every installed local model that can do this is a specialist model (medicine, maths, safety filters)" };
  const budget = memoryBudget(memory.total, runsOtherServices);
  const footprint = (model: LocalModel): number | undefined => {
    if (model.sizeBytes === undefined || (model.loadedBytes !== undefined && model.loadedBytes < model.sizeBytes / 2)) return undefined;
    const estimate = footprintBytes({ weightsBytes: model.sizeBytes, contextTokens: model.contextTokens ?? ASSUMED_CONTEXT_TOKENS,
      ...(model.kvElementsPerToken !== undefined ? { kvElementsPerToken: model.kvElementsPerToken } : {}) }, memory.kvCacheType);
    return Math.max(estimate, model.loadedBytes ?? 0);
  };
  const heldElsewhere = (model: LocalModel) => models.reduce((sum, other) =>
    other.loaded && hostOf(other) !== hostOf(model) ? sum + (other.loadedBytes ?? other.sizeBytes ?? 0) : sum, 0);
  const fitting = general.filter((model) => {
    const needed = footprint(model);
    return needed !== undefined && needed + heldElsewhere(model) <= budget;
  });
  if (!fitting.length) {
    return { reason: `no installed local model that can do this has a size Atomic can check within the ${gb(budget)} local models may use (${runsOtherServices ? 50 : 60}% of this machine's ${gb(memory.total)})` };
  }
  const suitable = tier === "engineering" ? fitting.filter((model) => CODING.test(modelName(model))) : fitting;
  if (!suitable.length) return { reason: "Engineering needs a local coding model, and none that fits is installed" };
  const pool = input.modelId ? suitable.filter((model) => model.id === input.modelId) : suitable;
  if (!pool.length) return { reason: "the requested local model does not fit this turn" };
  const kind = (model: LocalModel) => tier !== "engineering" && CODING.test(modelName(model)) ? 1 : 0;
  const ranked = [...pool].sort((a, b) => kind(a) - kind(b) || b.sizeBytes! - a.sizeBytes! || a.id.localeCompare(b.id));
  const step = Math.min(PRESSURE_STEPS[memory.pressure], ranked.length - 1);
  const best = ranked[step]!;
  const note = step > 0 ? `; ${step} below the largest, for ${memory.pressure} memory pressure`
    : memory.pressure !== "normal" ? `; the only one that fits, with ${memory.pressure} memory pressure` : "";
  return { id: best.id, reason: `${modelName(best)} (${gb(best.sizeBytes!)}, about ${gb(footprint(best)!)} in memory): the largest suitable ${tier === "engineering" ? "coding " : ""}model within ${gb(budget)}${note}` };
}

// ── the choice of engine ────────────────────────────────────────────────

export interface LocalEngineContext {
  candidates: readonly EngineCandidate[];
  /** The orchestrator and any Chief of Staff must reach teammates. */
  needsDelegation: boolean;
  needsWorkspaceFiles?: boolean;
  /** The computer the turn must drive (canDriveComputer). */
  computer?: LadderContext["computer"];
  refuse?: LadderContext["refuse"];
  /** An engine that cannot take the turn at all (not responding, or already
   * tried by this turn). */
  unusable?: (candidate: EngineCandidate) => boolean;
  /** Resting after its subscription ran out: it can still run a local model,
   * which bills nothing, but one that is not resting goes first. */
  resting?: (candidate: EngineCandidate) => boolean;
  /** Instance ids to try first, in order (the engine the ladder chose, the
   * one the bot is on). */
  prefer?: readonly string[];
}

/** An engine that lists this local model among its rows and can serve the
 * bot: available, not chat-only, able to delegate when the bot must, not
 * refused for this turn. */
export function localEngineFor(modelId: string, context: LocalEngineContext): EngineCandidate | undefined {
  const prefer = context.prefer ?? [];
  const rank = (candidate: EngineCandidate) => {
    const preferred = prefer.indexOf(candidate.instanceId);
    return [preferred < 0 ? prefer.length : preferred, context.resting?.(candidate) ? 1 : 0, candidate.snapshot.authenticated === false ? 1 : 0];
  };
  const usable = context.candidates.filter((candidate) => candidate.snapshot.state === "available" &&
    candidate.capabilities?.chatOnly !== true && (!context.needsDelegation || candidate.capabilities?.agentsMcp === true) &&
    (!context.needsWorkspaceFiles || supportsWorkspaceFiles(candidate.driverKind)) &&
    canDriveComputer(candidate, context.computer) && candidate.models.options.some((option) => option.id === modelId) && !context.refuse?.(candidate) && !context.unusable?.(candidate));
  return usable.map((candidate, index) => ({ candidate, key: [...rank(candidate), index] }))
    .sort((a, b) => a.key.reduce((diff, value, i) => diff || value - b.key[i]!, 0))[0]?.candidate;
}

/** Where a turn runs in local mode: the model chosen among those some engine
 * here can run for this bot, and that engine. Undefined selection, with the
 * reason, when there is none: the caller keeps the key band. */
export function localModePlacement(input: LocalEngineContext & {
  models: readonly LocalModel[];
  tier: BotTier;
  needs: LocalNeeds;
  memory: MemoryInfo;
}): { selection?: ModelSelection; candidate?: EngineCandidate; reason: string } {
  const runnable = input.models.filter((model) => localEngineFor(model.id, input));
  if (input.models.length && !runnable.length) return { reason: "no engine here can run the installed local models for this bot" };
  const choice = chooseLocalModel({ models: runnable, tier: input.tier, needs: input.needs, memory: input.memory,
    runsOtherServices: localModelSettings.runsOtherServices });
  if (choice.id === undefined) return { reason: choice.reason };
  const candidate = localEngineFor(choice.id, input)!;
  return { selection: { instanceId: candidate.instanceId, model: choice.id }, candidate, reason: choice.reason };
}

/** Apply the same memory and capability checks to automatic class ladders. */
export function localModelRefusal(inventory: LocalModelInventory, tier: BotTier,
  needs: LocalNeeds = { tools: true, vision: false }, isLocal: (candidate: EngineCandidate, model: string) => boolean): LadderContext["accept"] {
  return (candidate, model) => {
    if (!isLocal(candidate, model)) return undefined;
    if (inventory.stale()) void inventory.refresh().catch(() => []);
    return chooseLocalModel({ models: inventory.current(), tier, needs, memory: machineMemory(), modelId: model }).id ? undefined : "local";
  };
}
