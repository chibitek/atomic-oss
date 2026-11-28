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
//   - the choice of model: the smallest one that does the job, never the
//     biggest (chooseLocalModel);
//   - the choice of engine to run it on: one that lists the model among its
//     local rows (mergeLocalInject) and can serve this bot (localEngineFor).
// The person chose local mode, so unlike automatic failover it applies to
// every tier, Engineering included.
import { freemem, totalmem } from "node:os";

import type { BotTier } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { anthropicBaseUrl, decodeInjectId, encodeInjectId, hostApiKey, probedLocalHost, type LocalHost } from "./drivers/local-inject.ts";
import { canDriveComputer, type LadderContext } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { isOllamaCloudModel } from "../shared/local-models.ts";

/** One installed model a local host can run. */
export interface LocalModel {
  /** The inject id engines list it under (`ollama::qwen3:8b`). */
  id: string;
  /** Bytes on disk, roughly what it takes in memory; unknown for LM Studio. */
  sizeBytes?: number;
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

export interface MemoryInfo {
  free: number;
  total: number;
}

export type LocalChoice = { id: string; reason: string } | { id?: undefined; reason: string };

const GB = 1024 ** 3;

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
 * says it can use tools or see images. */
export function ollamaChatModels(tags: unknown, ps: unknown, shows: ReadonlyMap<string, unknown>, hostId = "ollama"): LocalModel[] {
  const loaded = new Set(records(ps, "models").map(rowName).filter((name): name is string => Boolean(name)));
  const out: LocalModel[] = [];
  for (const row of records(tags, "models")) {
    const name = rowName(row);
    if (!name || isOllamaCloudModel({ ...row, name }) || EMBEDDING.test(name)) continue;
    const show = shows.get(name);
    const listed = show && typeof show === "object" ? stringList((show as { capabilities?: unknown }).capabilities) : undefined;
    if (listed && !listed.includes("completion")) continue;
    const size = typeof row.size === "number" && Number.isFinite(row.size) && row.size > 0 ? row.size : undefined;
    out.push({ id: encodeInjectId(hostId, name), ...(size ? { sizeBytes: size } : {}), loaded: loaded.has(name),
      capabilities: listed ?? ["completion"] });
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
    if (lmStudio) found.push(...lmStudioChatModels(await hostJson(lmStudio, "/api/v0/models", this.fetchImpl), lmStudio.id));
    this.models = found;
    this.readAt = this.now();
    return found;
  }
}

export const machineMemory = (): MemoryInfo => ({ free: freemem(), total: totalmem() });

// ── the choice of model ─────────────────────────────────────────────────

/** Models built for code. Engineering asks for one. */
const CODING = /cod(?:er|ing|estral)|devstral|starcoder|codellama|codegemma/i;
/** Models tuned for one field (medicine, maths, safety filters): a general
 * job reaches for them last. */
const SPECIALIST = /medgemma|meditron|biomistral|mathstral|llama-?guard|shieldgemma|guardian/i;

/** Memory a model takes while it answers: its weights and a working context. */
const workingBytes = (sizeBytes: number) => sizeBytes * 1.2 + 1 * GB;
/** Memory left for everything else while a local model runs. */
const RESERVED_BYTES = 4 * GB;
/** It loads on this machine at all, leaving 4 GB for everything else. */
const fitsMachine = (model: LocalModel, memory: MemoryInfo) =>
  model.loaded || model.sizeBytes === undefined || workingBytes(model.sizeBytes) + RESERVED_BYTES <= memory.total;
/** The largest model (bytes on disk) that loads on a machine with
 * `totalBytes` of memory, by the same rule as fitsMachine; 0 when none can.
 * Takes the total as an argument so a test can size its fixtures from the
 * machine it runs on (os.totalmem()) instead of assuming a big one. */
export const largestModelFor = (totalBytes: number): number => Math.max(0, (totalBytes - RESERVED_BYTES - 1 * GB) / 1.2);
/** It loads into memory that is free right now. */
const fitsFreeMemory = (model: LocalModel, memory: MemoryInfo) =>
  model.sizeBytes !== undefined && workingBytes(model.sizeBytes) <= memory.free;

const modelName = (model: LocalModel) => decodeInjectId(model.id)?.model ?? model.id;
const gb = (bytes: number | undefined) => (bytes === undefined ? "size unknown" : `${(bytes / GB).toFixed(1)} GB`);

/** The local model for one turn: the smallest installed model that does the
 * job, not the biggest. It must chat, use tools when the bot does, and see
 * images when the turn has them. Engineering takes a coding model and
 * nothing else; other jobs prefer a general model, then a coding one, then
 * a specialist. Within that, a model already loaded wins (no load, no extra
 * memory), then one that fits in free memory, then one that fits this
 * machine at all, smallest first; a model too big for this machine is never
 * chosen. Undefined, with the reason, when nothing fits. */
export function chooseLocalModel(input: {
  models: readonly LocalModel[];
  tier: BotTier;
  needs: LocalNeeds;
  memory: MemoryInfo;
}): LocalChoice {
  const { models, tier, needs, memory } = input;
  const capable = models.filter((model) => model.capabilities.includes("completion") &&
    (!needs.tools || model.capabilities.includes("tools")) && (!needs.vision || model.capabilities.includes("vision")));
  const wanted = [needs.tools ? "tools" : "", needs.vision ? "images" : ""].filter(Boolean).join(" and ");
  if (!models.length) return { reason: "no local chat model is installed" };
  if (!capable.length) return { reason: `no installed local model can chat${wanted ? ` with ${wanted}` : ""}` };
  const fitting = capable.filter((model) => fitsMachine(model, memory));
  if (!fitting.length) return { reason: `every local model that can do this is too big for this machine's ${gb(memory.total)} of memory` };
  const pool = tier === "engineering" ? fitting.filter((model) => CODING.test(modelName(model))) : fitting;
  if (!pool.length) return { reason: "Engineering needs a local coding model, and none that fits is installed" };
  const kind = (model: LocalModel) => SPECIALIST.test(modelName(model)) ? 2 : tier !== "engineering" && CODING.test(modelName(model)) ? 1 : 0;
  const room = (model: LocalModel) => model.loaded ? 0 : fitsFreeMemory(model, memory) ? 1 : model.sizeBytes === undefined ? 3 : 2;
  const [best] = [...pool].sort((a, b) => kind(a) - kind(b) || room(a) - room(b) ||
    (a.sizeBytes ?? Number.MAX_SAFE_INTEGER) - (b.sizeBytes ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  const why = ["already loaded", "fits in free memory", "fits this machine", "size unknown"][room(best!)];
  return { id: best!.id, reason: `${modelName(best!)} (${gb(best!.sizeBytes)}): ${why}, the smallest suitable ${tier === "engineering" ? "coding " : ""}model` };
}

// ── the choice of engine ────────────────────────────────────────────────

export interface LocalEngineContext {
  candidates: readonly EngineCandidate[];
  /** The orchestrator and any Chief of Staff must reach teammates. */
  needsDelegation: boolean;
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
  const choice = chooseLocalModel({ models: runnable, tier: input.tier, needs: input.needs, memory: input.memory });
  if (choice.id === undefined) return { reason: choice.reason };
  const candidate = localEngineFor(choice.id, input)!;
  return { selection: { instanceId: candidate.instanceId, model: choice.id }, candidate, reason: choice.reason };
}
