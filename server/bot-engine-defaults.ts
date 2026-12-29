// Every bot on Atomic Engine (Auto), and every Engineering bot asking for the
// Plata class (Erick, 2026-12-23). New bots are already made that way
// (default-model-selection.ts); this puts the bots an install already has on
// it, once per BOT_ENGINE_DEFAULTS_VERSION. What a person changes afterwards
// holds until the version is raised.
//
// Left alone: Chibi (chibi-defaults.ts), a subscription's own bot and a
// Private Bot (each runs only on its own account), and a bot on a model this
// computer serves, which a person chose so its work stays here. A thread
// follows the same rule (Erick, 2026-12-24): one with a model or class of its
// own goes back to its bot's class, unless its model runs on this computer.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ATOMIC_AUTO_RUNG, type BotTier, type ModelClass } from "../shared/engine-tiers.ts";
import { isPersonalBot } from "../shared/personal-bot.ts";
import { isSubscriptionBot } from "../shared/subscription-bots.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { writeFileAtomic } from "./atomic.ts";
import { BUILTIN_CHIBI } from "./builtin-chibi.ts";
import { withoutTierEdits } from "./chibi-defaults.ts";
import { deriveTier } from "./engine-tiers.ts";
import { localModel, type EngineCandidate } from "./harness-import/engine-policy.ts";

export const BOT_ENGINE_DEFAULTS_VERSION = 1;

/** Where the version last applied is kept, with what it replaced. */
export const BOT_ENGINE_DEFAULTS_FILE = "bot-engine-defaults.json";

interface Thread {
  threadId: string;
  modelSelection?: ModelSelection;
  modelAuto?: true;
  modelPicked?: true;
  engineClass?: ModelClass | "tier";
}

interface Bot {
  id: string;
  name: string;
  title: string;
  builtin?: string;
  tier?: BotTier;
  enginePin?: boolean;
  modelClass?: ModelClass;
  modelSelection: ModelSelection;
  subscription?: unknown;
  personal?: unknown;
  tasks?: readonly Thread[];
}

export function appliedBotEngineDefaults(dataDir: string): number {
  const file = join(dataDir, BOT_ENGINE_DEFAULTS_FILE);
  if (!existsSync(file)) return 0;
  try {
    const version = (JSON.parse(readFileSync(file, "utf8")) as { version?: unknown }).version;
    return typeof version === "number" && Number.isInteger(version) ? version : 0;
  } catch {
    return 0;
  }
}

/** A bot named or titled for engineering that was stored on the Writing
 * tier, the one a job Atomic could not tell gets. */
const misfiledEngineer = (bot: Bot) => bot.tier === "writing" && deriveTier({ name: bot.name, title: bot.title }) === "engineering";

type Saved = Pick<Bot, "id" | "tier" | "enginePin" | "modelClass" | "modelSelection">;
type SavedThread = Pick<Thread, "threadId" | "modelSelection" | "modelPicked" | "engineClass"> & { botId: string };
interface Previous { engineTiers?: Record<string, unknown>; bots: Saved[]; threads: SavedThread[] }

const saved = ({ id, tier, enginePin, modelClass, modelSelection }: Bot): Saved => ({ id, tier, enginePin, modelClass, modelSelection });
const savedThread = (bot: Bot, { threadId, modelSelection, modelPicked, engineClass }: Thread): SavedThread => ({ botId: bot.id, threadId, modelSelection, modelPicked, engineClass });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a start that stopped halfway recorded, for this one to finish. */
function unfinished(dataDir: string): Previous | undefined {
  try {
    const record = JSON.parse(readFileSync(join(dataDir, BOT_ENGINE_DEFAULTS_FILE), "utf8")) as { applying?: unknown; previous?: Previous };
    return record.applying === BOT_ENGINE_DEFAULTS_VERSION && Array.isArray(record.previous?.bots) && Array.isArray(record.previous.threads) ? record.previous : undefined;
  } catch {
    return undefined;
  }
}

/** Apply the defaults once per version. Waits for a start where Atomic
 * Engine is ready: until then nothing is changed or recorded. A start that stops halfway
 * is finished by the next one, which leaves what changed since. True when it
 * applied; a failure is logged and never stops the start. */
export async function applyBotEngineDefaults<T extends EngineCandidate>(deps: {
  dataDir: string;
  cfg: { engineTiers?: Record<string, unknown> };
  saveConfig: (patch: { engineTiers: Record<string, unknown> }) => void;
  store: { bots: readonly Bot[]; setEngineTier(botId: string, change: { tier?: BotTier; enginePin: false; modelClass: null; modelSelection: ModelSelection; followThreads: readonly string[]; keepThreads: readonly string[] }): unknown;
    setThreadEngineClass(botId: string, threadId: string, engineClass: "tier", selection: ModelSelection): unknown };
  engines: () => Promise<readonly T[]>;
  refused: (engine: T) => string | undefined;
  /** A model this computer serves (index.ts isLocalModel). */
  isLocal: (engine: T, model: string) => boolean;
}): Promise<boolean> {
  try {
    return await apply(deps);
  } catch (error) {
    console.error(`[engine] could not put every bot on Atomic Engine (Auto); the next start tries again: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

async function apply<T extends EngineCandidate>(deps: Parameters<typeof applyBotEngineDefaults<T>>[0]): Promise<boolean> {
  if (appliedBotEngineDefaults(deps.dataDir) >= BOT_ENGINE_DEFAULTS_VERSION) return false;
  const engines = await deps.engines();
  const auto: ModelSelection = { instanceId: ATOMIC_AUTO_RUNG.engine, model: ATOMIC_AUTO_RUNG.model! };
  const ready = engines.some((engine) => engine.instanceId === auto.instanceId && engine.snapshot.state === "available" &&
    engine.snapshot.authenticated !== false && engine.models.options.some((option) => option.id === auto.model) && deps.refused(engine) === undefined);
  if (!ready) return false;
  const local = ({ instanceId, model }: ModelSelection) => {
    const engine = engines.find((candidate) => candidate.instanceId === instanceId);
    // An engine that is gone still says where its model ran.
    return engine ? deps.isLocal(engine, model) : localModel({ instanceId, driverKind: "" }, model);
  };
  const staysHere = (thread: Thread) => !thread.modelAuto && thread.modelSelection !== undefined && local(thread.modelSelection);
  const record = (state: { applying: number } | { version: number }, previous: Previous) =>
    writeFileAtomic(join(deps.dataDir, BOT_ENGINE_DEFAULTS_FILE), `${JSON.stringify({ ...state, appliedAt: new Date().toISOString(), previous }, null, 2)}\n`);
  const started = unfinished(deps.dataDir);
  const ownAccount = (bot: Bot) => bot.builtin === BUILTIN_CHIBI || isSubscriptionBot(bot) || isPersonalBot(bot);
  const shared = deps.store.bots.filter((bot) => !ownAccount(bot));
  const eligible = shared.filter((bot) => !local(bot.modelSelection));
  const bots = started ? eligible.filter((bot) => started.bots.some((before) => same(before, saved(bot)))) : eligible;
  const threads = shared.flatMap((bot) => (bot.tasks ?? []).filter((thread) => (thread.modelPicked || thread.engineClass) && !staysHere(thread))
    .map((thread) => savedThread(bot, thread))).filter((thread) => !started || started.threads.some((before) => same(before, thread)));
  const engineTiers = !started || same(started.engineTiers, deps.cfg.engineTiers) ? withoutTierEdits(deps.cfg.engineTiers, "engineering") : undefined;
  const previous: Previous = started ?? { ...(engineTiers ? { engineTiers: deps.cfg.engineTiers } : {}), bots: bots.map(saved), threads };
  // Recorded before anything changes, so what each bot and thread was set to is never lost.
  record({ applying: BOT_ENGINE_DEFAULTS_VERSION }, previous);
  if (engineTiers) {
    deps.saveConfig({ engineTiers });
    deps.cfg.engineTiers = engineTiers;
  }
  for (const bot of bots) {
    deps.store.setEngineTier(bot.id, { ...(misfiledEngineer(bot) ? { tier: "engineering" as const } : {}), enginePin: false, modelClass: null, modelSelection: auto,
      followThreads: threads.filter((thread) => thread.botId === bot.id).map((thread) => thread.threadId),
      keepThreads: (bot.tasks ?? []).filter(staysHere).map((thread) => thread.threadId) });
  }
  // A bot that stays on this computer keeps its model; a thread of its that a
  // person sent to another account takes its tier's class instead.
  const moved = new Set(eligible.map((bot) => bot.id));
  for (const thread of threads) {
    if (!moved.has(thread.botId)) deps.store.setThreadEngineClass(thread.botId, thread.threadId, "tier", auto);
  }
  record({ version: BOT_ENGINE_DEFAULTS_VERSION }, previous);
  console.log(`[engine] put ${bots.length} bots and ${threads.length} threads with their own model or class on Atomic Engine (Auto)${engineTiers ? " and Engineering back on its default class and order" : ""}`);
  return true;
}
