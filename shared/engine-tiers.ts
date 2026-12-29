/** Engine tiers (docs/chibitek/engine-tiers.md): every bot has a tier that
 * describes its job, and each tier owns an ordered ladder of engines. The
 * server walks the ladder at the start of a turn; these are the shapes the
 * server and the desktop client share. */

export const BOT_TIERS = ["orchestrator", "engineering", "research", "writing", "routine"] as const;
export type BotTier = (typeof BOT_TIERS)[number];

export function isBotTier(value: unknown): value is BotTier {
  return typeof value === "string" && (BOT_TIERS as readonly string[]).includes(value);
}

/** Model classes (docs/chibitek/engine-tiers.md, "Model classes"), best
 * first: Mezcal (the top frontier), Plata (Opus level), Reposado (Sonnet
 * level), Añejo (Haiku level, and local models). The names are the ids: the
 * same string in code, the API, config files and every locale. */
export const MODEL_CLASSES = ["Mezcal", "Plata", "Reposado", "Añejo"] as const;
export type ModelClass = (typeof MODEL_CLASSES)[number];

export function isModelClass(value: unknown): value is ModelClass {
  return typeof value === "string" && (MODEL_CLASSES as readonly string[]).includes(value);
}

/** What happens when a connection hits its plan limit (Capy run-out setting).
 * ask: stop before any next connection. ask-before-paid (default): move to
 * another subscription, and stop before a pay-per-use key.
 * keep-going: move on, including onto pay-per-use keys. */
export const CONNECTION_RUN_OUT_POLICIES = ["ask", "ask-before-paid", "keep-going"] as const;
export type ConnectionRunOutPolicy = (typeof CONNECTION_RUN_OUT_POLICIES)[number];
export const DEFAULT_CONNECTION_RUN_OUT: ConnectionRunOutPolicy = "ask-before-paid";

export function isConnectionRunOutPolicy(value: unknown): value is ConnectionRunOutPolicy {
  return typeof value === "string" && (CONNECTION_RUN_OUT_POLICIES as readonly string[]).includes(value);
}

/** The levels step 3 graded before classes, as older config and override
 * files still hold them: L1 Mezcal, L2 Plata, L3 Reposado, L4 Añejo. */
export const LEGACY_LEVEL_CLASSES: Readonly<Record<"L1" | "L2" | "L3" | "L4", ModelClass>> = {
  L1: "Mezcal", L2: "Plata", L3: "Reposado", L4: "Añejo",
};

/** A class, or a legacy level mapped to its class; undefined for anything else. */
export function toModelClass(value: unknown): ModelClass | undefined {
  if (isModelClass(value)) return value;
  return typeof value === "string" && Object.hasOwn(LEGACY_LEVEL_CLASSES, value)
    ? LEGACY_LEVEL_CLASSES[value as keyof typeof LEGACY_LEVEL_CLASSES] : undefined;
}

/** The class one below, or undefined for Añejo. */
export const classBelow = (modelClass: ModelClass): ModelClass | undefined => MODEL_CLASSES[MODEL_CLASSES.indexOf(modelClass) + 1];

/** Lowest Intelligence Index score (Artificial Analysis) for each class but
 * Añejo, which takes everything below Reposado. Editable in Settings. */
export type ClassBands = Record<Exclude<ModelClass, "Añejo">, number>;
export const DEFAULT_CLASS_BANDS: Readonly<ClassBands> = { Mezcal: 50, Plata: 44, Reposado: 38 };

/** Hand-written ladders, used only when no model has a class yet (the
 * server always has the bundled baseline, so in practice the generated
 * ladders below apply). Pay-per-token engines need no rung: they form the
 * automatic last band of every ladder (resolveLadder).
 *
 * Erick's own ladders (2026-10-25), each per-install instance id
 * ("claude-<uuid>") reduced to its driver kind so a fresh install matches
 * whatever account it has (matchesEngine); the exact engine+model
 * duplicates that collapse created are dropped. */
/** Atomic Engine (Auto): the first rung of every tier's ladder, hand-written
 * or generated, and the model Chibi and new bots are made on (Erick,
 * 2026-11-15, replacing 2026-10-13's "Chibi runs on Claude"). The engine
 * walks subscriptions by class, then local models, free accounts when "Allow
 * free models" is on, then API keys. The rungs after it are the fallback when
 * Atomic Engine is not installed, signed out or refused. */
export const ATOMIC_AUTO_RUNG: Readonly<LadderEntry> = Object.freeze({ engine: "atomic-engine", model: "atomic/auto" });

const isAtomicAuto = (entry: LadderEntry) => entry.engine === ATOMIC_AUTO_RUNG.engine && entry.model?.toLowerCase() === ATOMIC_AUTO_RUNG.model;

/** A ladder led by Atomic Engine (Auto), every bot's default engine (Erick,
 * 2026-12-23): the one place that orders it. A saved ladder that names the
 * rung lower has it moved up, never repeated; one that leaves it out gets
 * it. The other rungs keep their order, and an Atomic Engine rung on one
 * named model is another rung, left where it is. A person's ladder used to
 * replace the default whole, so one saved before 2026-11-15 never started a
 * turn on Atomic Engine. A pinned bot walks no ladder and is not touched. */
export function atomicAutoFirst(ladder: readonly LadderEntry[]): LadderEntry[] {
  const auto = ladder.find(isAtomicAuto) ?? ATOMIC_AUTO_RUNG;
  return [{ ...auto }, ...ladder.filter((entry) => !isAtomicAuto(entry)).map((entry) => ({ ...entry }))];
}

/** Shown wherever a person adds, picks or allows free models. */
export const FREE_SESSION_WARNING = "Using free may cause data from that session to be trained on by a vendor.";

/** Chibi's fallback on an install without Atomic Engine (Erick, 2026-11-13):
 * Automatic, the Plata class, on Claude. It is the Orchestrator's rung right
 * after Atomic Engine (Auto), hand-written or generated. The rung carries its
 * class, so it must be a Plata model: Claude Opus 5 (Artificial Analysis
 * medium 44.8, high 48.1: 46.5). It was Claude Sonnet 5.5 until 2026-11-15,
 * which grades Reposado by Atomic's own rule (medium 40.8, high 46.8 on
 * Intelligence Index v4.3.2: 43.8, under Plata's 44) and was only labelled
 * Plata here. */
export const CHIBI_DEFAULT_RUNG: Readonly<LadderEntry> = Object.freeze({ engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" });

/** The class Chibi is put in by default, on every platform (Erick,
 * 2026-12-15): Plata, as the bot's own class rather than Automatic, so it
 * holds whatever the Orchestrator tier is later set to. While the
 * Orchestrator asks for Plata (its default), Chibi's ladder is that tier's
 * (ladderForClass), led by Atomic Engine (Auto), which runs each
 * subscription's best Plata model and fails over by class
 * (server/atomic-engine-classes.ts); CHIBI_DEFAULT_RUNG and the graded Plata
 * models are the fallback without the engine. */
export const CHIBI_DEFAULT_CLASS: ModelClass = "Plata";

/** Raised whenever Chibi's default changes: each install whose Chibi holds
 * an older number is put back on the default once, whatever it was set to
 * (server/chibi-defaults.ts applyChibiDefaults). 2: Atomic Engine (Auto)
 * (2026-11-15). 3: the Plata class (CHIBI_DEFAULT_CLASS, 2026-12-15). */
export const CHIBI_DEFAULTS_VERSION = 3;

export const DEFAULT_LADDERS: Readonly<Record<BotTier, readonly LadderEntry[]>> = {
  orchestrator: [
    { ...ATOMIC_AUTO_RUNG },
    { ...CHIBI_DEFAULT_RUNG },
    { engine: "claudeAgent", model: "claude-opus-5-5", modelClass: "Plata" },
    { engine: "codex", model: "gpt-6-sol" },
    { engine: "opencodeGo", model: "opencode-go/gemini-4-argon" },
    { engine: "hermes", model: "nous:x-ai/grok-4.6" },
    { engine: "ollamaCloud", model: "glm-5.3" },
    { engine: "museCode", model: "muse-spark-1.2" },
    { engine: "antigravity", model: "gemini-3.8-flash-medium" },
    { engine: "cursorAgent", model: "auto" },
    { engine: "hermesAgent", model: "nous:meta/muse-spark-1.3", modelClass: "Plata" },
  ],
  engineering: [
    { ...ATOMIC_AUTO_RUNG },
    { engine: "codex", model: "gpt-6-sol" },
    { engine: "claude", model: "claude-opus-5-5" },
    { engine: "claudeAgent", model: "claude-opus-5-5" },
    { engine: "opencodeGo", model: "opencode-go/gemini-4-argon" },
    { engine: "grokAgent", model: "grok-4.7" },
    { engine: "kimi", model: "kimi-code/k3" },
    { engine: "hermesAgent", model: "nous:anthropic/claude-opus-5.5" },
    { engine: "cursorAgent", model: "auto" },
  ],
  research: [
    { ...ATOMIC_AUTO_RUNG },
    { engine: "openai-compat", model: "MiniMax-M2.5" },
    { engine: "vibe", model: "mistral-medium-3.5" },
    { engine: "antigravityAgent", model: "gemini-3.8-flash-low" },
    { engine: "cursorAgent", model: "auto" },
    { engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" },
    { engine: "cursorAgent", model: "claude-opus-5-high", modelClass: "Plata" },
    { engine: "opencodeGo", model: "opencode/claude-opus-5", modelClass: "Plata" },
  ],
  writing: [
    { ...ATOMIC_AUTO_RUNG },
    { engine: "claudeAgent", model: "claude-sonnet-5-5" },
    { engine: "claude", model: "claude-sonnet-5-5" },
    { engine: "codex", model: "gpt-5.6-luna" },
    { engine: "antigravity", model: "gemini-3.8-flash-high" },
    { engine: "antigravityAgent", model: "gemini-3.8-flash-high" },
    { engine: "hermes", model: "nous:moonshotai/kimi-k3" },
  ],
  routine: [
    { ...ATOMIC_AUTO_RUNG },
    { engine: "antigravityAgent", model: "gemini-3.8-flash-low" },
    { engine: "antigravity", model: "gemini-3.8-flash-low" },
    { engine: "openai-compat", model: "MiniMax-M2.5" },
    { engine: "cursor", model: "auto" },
    { engine: "mistral", model: "mistral-medium", modelClass: "Añejo" },
  ],
};

export function classForScore(score: number, bands: ClassBands = DEFAULT_CLASS_BANDS): ModelClass {
  if (score >= bands.Mezcal) return "Mezcal";
  if (score >= bands.Plata) return "Plata";
  if (score >= bands.Reposado) return "Reposado";
  return "Añejo";
}

/** The class each tier asks for by default; a person can change it in
 * Settings (config.json `engineTiers.classes`). */
export const DEFAULT_TIER_CLASSES: Readonly<Record<BotTier, ModelClass>> = {
  // Chibi runs on Claude at Plata (Erick, 2026-10-13); server/engine-tiers.ts
  // puts CHIBI_DEFAULT_RUNG, then Claude's other rungs, first in its ladder.
  orchestrator: "Plata",
  engineering: "Plata", // Erick, 2026-12-23: Plata on Atomic Engine (Auto); it was Mezcal
  // Research and Routine ask for the cheapest class (Erick, 2026-10-25).
  research: "Añejo",
  writing: "Plata",
  routine: "Añejo",
};

/** How a bot's engine is chosen, one mode at a time: its tier's ladder
 * (Automatic), the generated ladder of a class a person chose for it, or the
 * exact model it is pinned to. On the record a pin is `enginePin: true` and a
 * class is `modelClass`; a record holding both reads as pinned. */
export type EngineMode = { kind: "tier" } | { kind: "class"; modelClass: ModelClass } | { kind: "pinned" };

/** A person's class choice at an API boundary: a class, or null for
 * "Automatic (by tier)"; undefined when the value is neither. */
export function parseClassChoice(value: unknown): ModelClass | null | undefined {
  if (value === null) return null;
  return isModelClass(value) ? value : undefined;
}

export function botEngineMode(bot: { enginePin?: boolean; modelClass?: unknown }): EngineMode {
  if (bot.enginePin === true) return { kind: "pinned" };
  return isModelClass(bot.modelClass) ? { kind: "class", modelClass: bot.modelClass } : { kind: "tier" };
}

/** One thread's mode. A thread whose model a person chose (`modelAuto`
 * absent) keeps it; a thread given its own class, or "tier", follows that;
 * any other follows its bot. */
export function threadEngineMode(bot: { enginePin?: boolean; modelClass?: unknown },
  task: { modelAuto?: boolean; engineClass?: unknown }): EngineMode {
  if (!task.modelAuto) return { kind: "pinned" };
  if (task.engineClass === "tier") return { kind: "tier" };
  if (isModelClass(task.engineClass)) return { kind: "class", modelClass: task.engineClass };
  return botEngineMode(bot);
}

/** The class a turn in this mode asks for: the chosen one, else the tier's. */
export const modeClass = (mode: EngineMode, tierClass: ModelClass): ModelClass =>
  mode.kind === "class" ? mode.modelClass : tierClass;

/** The bot fields a mode stores, so a pin and a class are never both set: a
 * class clears the pin, a pin clears the class, Automatic clears both. */
export function engineModeFields(mode: EngineMode): { enginePin?: true; modelClass?: ModelClass } {
  if (mode.kind === "pinned") return { enginePin: true };
  return mode.kind === "class" ? { modelClass: mode.modelClass } : {};
}

/** One class a bot can be put on, and the model it would run on now. */
export interface BotClassOption {
  modelClass: ModelClass;
  /** The engine and model the class's ladder picks for this bot now;
   * absent when nothing in it is ready. */
  selection?: { instanceId: string; model: string };
  /** "Claude · Claude Opus 5.5". */
  label?: string;
}

/** `GET /api/bots/:id/model-classes`: the class choice for one bot and
 * thread, as the model picker shows it. */
export interface BotClassChoices {
  tier: BotTier;
  /** The class the bot's tier asks for. */
  tierClass: ModelClass;
  bot: EngineMode;
  /** The thread's own mode, when a thread was named. */
  thread?: EngineMode;
  options: BotClassOption[];
  /** "Allow free models" (engineTiers.includeFree), shown beside Atomic Engine (Auto). */
  includeFree?: boolean;
  /** Hosted workspaces choose models centrally: there is no class choice. */
  disabled?: boolean;
}

/** Tiers whose turns may drop one class when nothing in the required class
 * is left; Orchestrator, Engineering and Research never do. */
export const TIERS_THAT_MAY_DROP_A_CLASS: readonly BotTier[] = ["writing", "routine"];

/** The short effort word the model chip shows: "Mezcal (Med)". */
export function effortShort(effort: string | undefined): string | undefined {
  switch (effort) {
    case "low": return "Low";
    case "medium": return "Med";
    case "high": return "High";
    case "xhigh": return "X-High";
    case "max": return "Max";
    case "minimal": return "Min";
    default: return undefined;
  }
}

/** Why an engine failed a turn over to the next one (docs/chibitek/
 * engine-tiers.md, "Automatic failover"): out of its usage allowance, signed
 * out, gone fully silent mid-turn, or asking for a short pause (a rate limit
 * that outlasted the driver's retries), or any other provider failure
 * (`provider_error`: an unrecognised error is a reason to try the next
 * engine, never a reason to stop the turn). */
export type EngineFailoverReason = "usage_limited" | "auth_failed" | "stalled" | "rate_limited" | "request_rejected" | "provider_error";

/** How Atomic knows when a rest ends: the provider `stated` the time; it is
 * `computed` from what the provider said (a rolling window's end, the latest
 * it can be, checked sooner by silent probes); a silent probe found room
 * again (`probed`); or it is Atomic's own cool-down (`estimated`). */
export type EngineRestBasis = "stated" | "computed" | "probed" | "estimated";

/** Why an engine is resting: a failover reason, or a person pressed
 * "Simulate out of tokens" in Settings. */
export type EngineRestReason = EngineFailoverReason | "simulated";

/** An engine resting now: passed over by every ladder until `until` (epoch
 * ms), or, for a failed sign-in, until it reports signed in again. */
export interface EngineRestState {
  reason: EngineRestReason;
  until: number;
  /** How `until` is known; `computed` rests are probed sooner. */
  known?: EngineRestBasis;
  /** The next silent probe for room, on a `computed` rest. */
  nextProbeAt?: number;
  /** A failed sign-in: Settings says "Needs sign-in" instead of a time. */
  needsSignIn?: boolean;
  /** The account's API key expired or was revoked: Settings says to replace
   * the key. It rests until the key is replaced or a probe finds it works. */
  keyExpired?: boolean;
  /** It went silent mid-turn: Settings says "Not responding" with the time. */
  notResponding?: boolean;
}

/** One rest in an engine's history, newest first in the view. */
export interface EngineRestRecord {
  instanceId: string;
  label: string;
  /** The one provider it applied to, on an engine that runs many
   * (Hermes' "deepinfra"); absent for the whole engine. */
  scope?: string;
  /** The signed-in account it applied to, when the engine reports one. */
  account?: string;
  reason: EngineRestReason;
  at: number;
  until: number;
  /** When it ended early: a person cleared it, the engine signed in again,
   * a silent probe found the engine has room again, or a person's Test of
   * the account passed. */
  endedAt?: number;
  endedBy?: "person" | "signed-in" | "probe" | "test";
  /** How `until` is known (EngineRestBasis). Absent on records written
   * before 0.1.122: read `resetStated`. */
  known?: EngineRestBasis;
  /** Silent probes that found the engine still out, so far. */
  probes?: number;
  /** The model the turn ran on when the limit was hit. */
  model?: string;
  /** The provider's own words about when it resets ("resets 3pm
   * (America/New_York)", "try again in 2 days 4 hours"), when it said. */
  resetText?: string;
  /** `until` is the time the provider stated (parsed from resetText); false
   * or absent when it said none and the default rest applied. */
  resetStated?: boolean;
  /** When the engine was next used successfully after the rest. */
  backAt?: number;
}

/** One stretch of time in which every subscription that could serve a turn
 * was resting, so Atomic ran turns on pay-per-use API keys (server/
 * pay-per-use.ts). The app announces it once, when it starts. */
export interface PayPerUseEpisode {
  id: string;
  startedAt: number;
  /** When the soonest subscription is expected back (epoch ms), if known. */
  resumesAt?: number;
  /** That subscription's engine, as Settings names it ("Claude"). */
  resumesLabel?: string;
  /** The person paused pay-per-use until then: turns stop instead. */
  pausedUntil?: number;
  /** The person chose local models (free) until then: turns run on a model
   * this machine serves instead of a key. */
  localUntil?: number;
  /** The person chose "Keep going" on the notice: pay-per-use is fine for
   * this episode, including for the Primary Bot sweep (server/primary-bot.ts). */
  keptGoingAt?: number;
  /** A turn found a subscription free again. */
  endedAt?: number;
  /** Turns that ran on an API key in this episode. */
  turns?: number;
  /** The Private Bot's own episode (shared/personal-bot.ts): its personal
   * subscriptions are resting and it has a personal pay-per-use key. Its
   * keys are used only after the person chooses "Keep going"; the company's
   * episodes never cover it. Absent on the company's episodes. */
  scope?: "personal";
  /** The Private Bot's episode asks for a company pay-per-use key rather than
   * a personal one. A yes to one never covers the other. */
  company?: true;
}

/** One rung of a ladder. `engine` names an instance id ("atomic-engine") or a
 * driver kind ("claudeAgent"). `model`, when set, is a model id, or part of
 * one, matched case-insensitively. `modelClass` is the class the rung was
 * chosen at; generated ladders fill it, hand-written rungs may leave it out
 * (older files wrote `level: "L1"`, which reads as its class).
 *
 * Every ladder is walked in two bands: subscription engines first, then
 * engines billed per token (API keys, the gateway, metered billing), which
 * are always included automatically at the end. */
export interface LadderEntry {
  engine: string;
  model?: string;
  modelClass?: ModelClass;
  /** A rung naming a driver kind uses one account of that provider: the one
   * the bot is already on, else the first signed in (rungAccounts). Set by a
   * person ("Any account"), it may use every account of the provider. Never
   * a default (Erick, 2026-11-13). */
  anyAccount?: true;
  /** "<Model> · Any subscription": the rung may run its model on every
   * subscription that serves it, of any provider, every account of each
   * (server/ladder-order.ts expandAnySubscription). Needs `model`. Set by a
   * person only, never a default, and not offered on a provider's own bot. */
  anySubscription?: true;
}

/** The subscription accounts one rung may use, from those matching it. A
 * rung naming an instance, or one a person set to "Any account", keeps them
 * all. Any other rung names a provider and gets one: the bot's own account
 * (`own`) when it can take the turn, else the first that can. `passedOver`
 * says an account cannot: refused for this turn (the personal line,
 * policy) or signed out. A signed-out account must never be the one a
 * provider is held to: that skipped every Claude rung on a computer whose
 * first Claude profile was signed out while the bot's own was ready. An
 * account that is only resting is still the provider's one account, so a
 * turn never moves to another account of the provider unasked. Keys are not
 * decided here: they join every ladder's last band by themselves. */
export function rungAccounts<T extends { instanceId: string }>(entry: LadderEntry, accounts: readonly T[],
  passedOver?: (account: T) => unknown, own?: string): readonly T[] {
  if (entry.anyAccount || accounts.length < 2 || accounts.some((account) => account.instanceId === entry.engine)) return accounts;
  const usable = accounts.filter((account) => !passedOver?.(account));
  return [usable.find((account) => account.instanceId === own) ?? usable[0] ?? accounts[0]!];
}

/** How an engine looks right now: ready to run, installed but signed out,
 * or not usable at all. */
export type EngineHealth = "ready" | "signed-out" | "unavailable";

export interface EngineTierEngine {
  instanceId: string;
  driverKind: string;
  label: string;
  health: EngineHealth;
  paid: boolean;
  /** Every model this provider currently offers. Settings uses this to keep
   * provider and model selection separate instead of hiding choices in one
   * very long flat ladder. */
  models: Array<{ id: string; label: string; paid: boolean }>;
  defaultModel?: string;
  /** Set while the engine is resting; every ladder passes over it. */
  rest?: EngineRestState;
}

export interface EngineTierRung extends LadderEntry {
  label: string;
  /** The best-placed engine this rung matches, if any is installed. */
  instanceId?: string;
  health: EngineHealth;
  paid: boolean;
  rest?: EngineRestState;
}

export interface EngineTierLadderView {
  tier: BotTier;
  /** The class this tier asks for, and whether a person changed it. */
  modelClass: ModelClass;
  classCustom: boolean;
  /** The rungs as written, in order. At turn time the subscription engines
   * among them are tried first, then the pay-per-token band. */
  ladder: EngineTierRung[];
  /** The person changed this ladder; resetting restores the generated one. */
  custom: boolean;
}

export interface EngineTiersView {
  tiers: EngineTierLadderView[];
  engines: EngineTierEngine[];
  /** Recent rests across all engines, newest first. */
  restHistory?: EngineRestRecord[];
  /** Pay-per-use episodes, newest first; an open one first of all. */
  payPerUse?: PayPerUseEpisode[];
  /** Hosted workspaces choose models centrally; tiers do not apply there. */
  disabled?: boolean;
  /** "Include free models in Auto" is on (docs/specs/free-models-in-auto). */
  includeFree?: boolean;
  /** When a connection hits its plan limit: ask, ask-before-paid (default), or keep-going. */
  connectionRunOut?: ConnectionRunOutPolicy;
}

export interface RebalanceEngine {
  instanceId: string;
  model: string;
  label: string;
}

export interface RebalanceRow {
  botId: string;
  name: string;
  current: RebalanceEngine;
  tier: BotTier;
  pinned: boolean;
  /** The tier Atomic suggests from the bot's name, title and instructions. */
  proposedTier: BotTier;
  /** The engine each tier's ladder would choose for this bot right now;
   * null when nothing on that ladder is ready. */
  proposals: Record<BotTier, RebalanceEngine | null>;
  /** Every model this machine serves (Ollama, LM Studio), on the engine
   * that would run it for this bot, so a person can put the bot on one by
   * hand; `blocked` says why this bot cannot use it (shown greyed, never
   * hidden). Local models are not on generated ladders unless graded, which
   * never keeps them from this list. */
  localOptions?: RebalanceLocalOption[];
}

export interface RebalanceLocalOption extends RebalanceEngine {
  blocked?: "chatOnly" | "delegate" | "refused";
}

export interface RebalanceChange {
  botId: string;
  tier: BotTier;
  /** true pins the bot to the proposed engine; false lets it follow its
   * tier's ladder from now on. */
  pin: boolean;
  /** A local model from the row's `localOptions` instead of the proposal;
   * the bot is pinned to it. */
  modelSelection?: { instanceId: string; model: string };
}

export interface RebalanceResult {
  applied: string[];
  skipped: Array<{ botId: string; reason: string }>;
}
