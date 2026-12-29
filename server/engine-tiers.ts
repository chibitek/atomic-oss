import { collectAvoidHosts, hostingProvider } from "./hosting-provider.ts";
export { failedHostingProviders, hostingProvider, inferHostingProviderFromError } from "./hosting-provider.ts";
import { canRetainLadderModel } from "./engine-ladder-retained-model.ts";
// Engine tiers (docs/chibitek/engine-tiers.md). A bot's tier owns an ordered
// ladder of engines; a bot that is not pinned runs each new turn on the first
// engine of its ladder that is ready. Everything here is pure except the
// snapshot cache, so the server wires it to the live registry and the tests
// drive it with plain candidates.
import { ATOMIC_AUTO_RUNG, BOT_TIERS, CHIBI_DEFAULT_RUNG, DEFAULT_LADDERS, DEFAULT_TIER_CLASSES, MODEL_CLASSES, atomicAutoFirst, classBelow, isBotTier, rungAccounts, toModelClass, type BotTier, type EngineHealth,
  type LadderEntry, type ModelClass, type RebalanceEngine, type RebalanceLocalOption, type RebalanceRow } from "../shared/engine-tiers.ts";
export { DEFAULT_LADDERS };
import { failoverExtras, mergeSkipped } from "./failover-extras.ts";
import { wasTried } from "./tried-routes.ts";
import { expandAnySubscription, orderRungs, type ClassedModel } from "./ladder-order.ts";
export type { ClassedModel };
import type { ModelSelection } from "../shared/wire.ts";
import { supportsWorkspaceFiles } from "./workspace.ts";
import { ATOMIC_ENGINE_INSTANCE, accountModel, engineIntent, freeCandidate, localModel, paidCandidate, perTokenModel, type EngineCandidate } from "./harness-import/engine-policy.ts";
export { needsWiderWalk, takeWider } from "./ladder-pick.ts";

/** Engines a tier tries first after Atomic Engine (Auto), whatever the
 * class catalog order says. Without Atomic Engine, Chibi runs on Claude:
 * Claude's best model graded in its class, then Claude's next (or Claude's
 * own default should the catalog grade only one there); other providers
 * follow only for when no Claude account is free (Erick, 2026-10-13, now
 * the fallback under Atomic Engine (Auto), 2026-11-15). */
const TIER_PREFERRED_DRIVERS: Partial<Record<BotTier, readonly string[]>> = {
  orchestrator: ["claudeAgent"],
};

/** How many of a tier's preferred rungs keep the top of its generated ladder: Atomic Engine (Auto) and two more. */
const PREFERRED_RUNGS = 3;

/** Every engine that runs a model of the class, the models in the order
 * given (cheapest per task, then per token, then fastest), each model's
 * engines in catalog order. */
function classRungs(models: readonly ClassedModel[], modelClass: ModelClass): LadderEntry[] {
  const out: LadderEntry[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    if (model.modelClass !== modelClass) continue;
    for (const run of model.runs) {
      const entry: LadderEntry = { engine: run.driverKind, model: run.model, modelClass };
      if (seen.has(entryKey(entry))) continue;
      seen.add(entryKey(entry));
      out.push(entry);
    }
  }
  return out;
}

/** One class's generated rungs: classRungs in harness-aware order (orderRungs). */
export function classLadder(models: readonly ClassedModel[], modelClass: ModelClass): LadderEntry[] {
  return orderRungs(classRungs(models, modelClass));
}

/** The ladders a refresh generates: each tier asks for its class, and its
 * ladder is every model in that class in harness-aware order (orderRungs)
 * after the tier's first PREFERRED_RUNGS preferred rungs (Atomic Engine (Auto) first). Subscriptions still
 * come before API keys when it is walked (resolveLadder). Falls back to the
 * hand-written ladder for a tier whose class has no model. */
export function generateLadders(models: readonly ClassedModel[], classes: Readonly<Record<BotTier, ModelClass>>): Record<BotTier, LadderEntry[]> {
  return Object.fromEntries(BOT_TIERS.map((tier) => {
    const seen = new Set<string>();
    const rungs = classRungs(models, classes[tier]);
    const drivers = TIER_PREFERRED_DRIVERS[tier] ?? [];
    const preferred = [{ ...ATOMIC_AUTO_RUNG }, ...(tier === "orchestrator" && classes[tier] === CHIBI_DEFAULT_RUNG.modelClass ? [{ ...CHIBI_DEFAULT_RUNG }] : []), ...rungs.filter((entry) => drivers.includes(entry.engine)), ...drivers.map((engine) => ({ engine }))];
    const pinned = Math.min(PREFERRED_RUNGS, preferred.length);
    const ordered = [...preferred, ...rungs].filter((entry) => {
      const key = entryKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [tier, rungs.length ? [...ordered.slice(0, pinned), ...orderRungs(ordered.slice(pinned))].slice(0, MAX_LADDER_LENGTH) : DEFAULT_LADDERS[tier].map((entry) => ({ ...entry }))];
  })) as Record<BotTier, LadderEntry[]>;
}

/** The ladder a bot's turns walk for the class they ask for: the tier's own
 * ladder (edits and the Orchestrator's Atomic Engine included) when that is
 * the tier's class, else the generated ladder of the class a person chose.
 * A class with no graded model has no rungs: the key band and Ollama Cloud
 * still join it when it is walked (resolveLadder). */
export function ladderForClass(modelClass: ModelClass, tierClass: ModelClass, tierLadder: readonly LadderEntry[],
  models: readonly ClassedModel[]): LadderEntry[] {
  if (modelClass === tierClass) return expandAnySubscription(tierLadder, models);
  return classLadder(models, modelClass).slice(0, MAX_LADDER_LENGTH);
}

export const MAX_LADDER_LENGTH = 24;
const ENGINE_NAME = /^[A-Za-z0-9][\w.-]{0,199}$/;

/** One stored rung, or undefined when it is not one. Lenient on purpose:
 * config.json must never be rejected for a hand-edited ladder. */
export function parseLadderEntry(value: unknown): LadderEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.engine !== "string" || !ENGINE_NAME.test(raw.engine)) return undefined;
  const entry: LadderEntry = { engine: raw.engine };
  if (typeof raw.model === "string" && raw.model.trim() && raw.model.length <= 200) entry.model = raw.model.trim();
  // `level` is how step 3 wrote it (L1-L4); it reads as the class.
  const modelClass = toModelClass(raw.modelClass) ?? toModelClass(raw.level);
  if (modelClass) entry.modelClass = modelClass;
  return { ...entry, ...(raw.anyAccount === true ? { anyAccount: true as const } : {}), ...(raw.anySubscription === true && entry.model ? { anySubscription: true as const } : {}) };
}

const entryKey = (entry: LadderEntry) => `${entry.engine}\u0000${(entry.model ?? "").toLowerCase()}`;

/** A ladder as stored, or undefined when the value is not a list. Invalid
 * and repeated rungs are dropped, and it is cut to MAX_LADDER_LENGTH. */
export function parseLadder(value: unknown): LadderEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: LadderEntry[] = [];
  for (const item of value) {
    const entry = parseLadderEntry(item);
    if (!entry || seen.has(entryKey(entry))) continue;
    seen.add(entryKey(entry));
    out.push(entry);
    if (out.length === MAX_LADDER_LENGTH) break;
  }
  return out;
}

/** Strict form for a person's edit: every rung must be valid and unique. */
export function checkedLadder(value: unknown): { ok: true; ladder: LadderEntry[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "ladder must be a list of engines" };
  if (value.length > MAX_LADDER_LENGTH) return { ok: false, error: `a ladder can hold at most ${MAX_LADDER_LENGTH} engines` };
  const ladder = parseLadder(value)!;
  if (ladder.length !== value.length) return { ok: false, error: "each engine must be named once, by instance id or driver" };
  return { ok: true, ladder };
}

export type Ladders = Readonly<Record<BotTier, readonly LadderEntry[]>>;

const configObject = (engineTiers: unknown): Record<string, unknown> =>
  engineTiers && typeof engineTiers === "object" && !Array.isArray(engineTiers) ? engineTiers as Record<string, unknown> : {};

/** The workspace's ladders: the defaults (the generated ones), with any tier the person edited replaced by their
 * list, each led by Atomic Engine (Auto) (atomicAutoFirst). `engineTiers` is config.json's raw value. */
export function engineTierLadders(engineTiers: unknown, defaults: Ladders = DEFAULT_LADDERS): Record<BotTier, LadderEntry[]> {
  const stored = configObject(engineTiers).ladders;
  const ladders = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
  return Object.fromEntries(BOT_TIERS.map((tier) => [tier,
    atomicAutoFirst(parseLadder(ladders[tier]) ?? defaults[tier]).slice(0, MAX_LADDER_LENGTH)])) as Record<BotTier, LadderEntry[]>;
}

/** The class each tier asks for: the defaults, with any a person changed
 * (config.json `engineTiers.classes`; an older L1-L4 value reads as its class). */
export function engineTierClasses(engineTiers: unknown): Record<BotTier, ModelClass> {
  const stored = configObject(engineTiers).classes;
  const classes = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
  return Object.fromEntries(BOT_TIERS.map((tier) => [tier, toModelClass(classes[tier]) ?? DEFAULT_TIER_CLASSES[tier]])) as Record<BotTier, ModelClass>;
}

/** config.json's `engineTiers`: only what a person changed. */
export type EngineTiersConfig = {
  ladders: Partial<Record<BotTier, LadderEntry[]>>;
  classes?: Partial<Record<BotTier, ModelClass>>;
  /** "Include free models in Auto" (docs/specs/free-models-in-auto): off by default. */
  includeFree?: boolean;
} & Record<string, unknown>;

/** "Allow free models" (config.json engineTiers.includeFree): off by default. */
export function engineTiersIncludeFree(engineTiers: unknown): boolean {
  return configObject(engineTiers).includeFree === true;
}

function storedClasses(engineTiers: unknown): Partial<Record<BotTier, ModelClass>> {
  const current = engineTierClasses(engineTiers);
  return Object.fromEntries(BOT_TIERS.filter((tier) => current[tier] !== DEFAULT_TIER_CLASSES[tier]).map((tier) => [tier, current[tier]]));
}

function withClasses(engineTiers: unknown, ladders: EngineTiersConfig["ladders"], classes: Partial<Record<BotTier, ModelClass>>): EngineTiersConfig {
  const { ladders: _ladders, classes: _classes, ...kept } = configObject(engineTiers); // kept: includeFree, connectionRunOut
  return Object.keys(classes).length ? { ...kept, ladders, classes } : { ...kept, ladders };
}

/** The config value to store after one tier's ladder changes, as it will be read (atomicAutoFirst). A ladder equal
 * to its default is not stored, so later default changes (a refresh) still reach it; null resets the tier. */
export function withLadder(engineTiers: unknown, tier: BotTier, ladder: LadderEntry[] | null, defaults: Ladders = DEFAULT_LADDERS): EngineTiersConfig {
  const stored = configObject(engineTiers).ladders;
  const raw = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
  const next: Partial<Record<BotTier, LadderEntry[]>> = {};
  for (const name of BOT_TIERS) {
    const value = name === tier ? ladder && atomicAutoFirst(ladder).slice(0, MAX_LADDER_LENGTH) : parseLadder(raw[name]) ?? null;
    if (value && JSON.stringify(value) !== JSON.stringify(defaults[name])) next[name] = value.map((entry) => ({ ...entry }));
  }
  return withClasses(engineTiers, next, storedClasses(engineTiers));
}

/** The config value to store after a tier's class changes; null resets it. */
export function withTierClass(engineTiers: unknown, tier: BotTier, modelClass: ModelClass | null): EngineTiersConfig {
  const stored = configObject(engineTiers).ladders;
  const ladders = stored && typeof stored === "object" && !Array.isArray(stored)
    ? Object.fromEntries(Object.entries(stored as Record<string, unknown>).flatMap(([name, value]) => {
      const parsed = isBotTier(name) ? parseLadder(value) : undefined;
      return parsed ? [[name, parsed]] : [];
    })) as EngineTiersConfig["ladders"] : {};
  const classes = storedClasses(engineTiers);
  if (modelClass && modelClass !== DEFAULT_TIER_CLASSES[tier]) classes[tier] = modelClass;
  else delete classes[tier];
  return withClasses(engineTiers, ladders, classes);
}

/** The tier a bot's job suggests. Chibi (and any Chief of Staff) orchestrates. */
export function deriveTier(bot: { builtin?: string; chiefOfStaff?: boolean; name: string; title: string; soul?: string; description?: string }): BotTier {
  if (bot.builtin === "chibi") return "orchestrator";
  return engineIntent({ chiefOfStaff: Boolean(bot.chiefOfStaff), name: bot.name, title: bot.title,
    persona: [bot.description, bot.soul].filter(Boolean).join("\n") });
}

/** A bot's tier: its stored one, else the derived one. Chibi is always the
 * orchestrator. */
export function botTier(bot: { tier?: unknown; builtin?: string; chiefOfStaff?: boolean; name: string; title: string; soul?: string; description?: string }): BotTier {
  if (bot.builtin === "chibi") return "orchestrator";
  return isBotTier(bot.tier) ? bot.tier : deriveTier(bot);
}

export function engineHealth(candidate: EngineCandidate): EngineHealth {
  if (candidate.snapshot.state !== "available") return "unavailable";
  if (candidate.snapshot.authenticated === false) return "signed-out";
  return candidate.models.default || candidate.models.options.length ? "ready" : "unavailable";
}

export const matchesEngine = (entry: LadderEntry, candidate: EngineCandidate) =>
  entry.engine === candidate.instanceId || entry.engine === candidate.driverKind;

/** The model a rung runs on this engine: its exact model id, else the first
 * id containing it, else (no model named) the engine's default. Where several
 * ids contain it (one model offered by many providers on Hermes), one that is
 * not billed per token comes first. */
function entryModel(entry: LadderEntry, candidate: EngineCandidate): string | undefined {
  if (!entry.model) return accountModel(candidate);
  const needle = entry.model.toLowerCase();
  const ids = [candidate.models.default, ...candidate.models.options.map((option) => option.id)].filter(Boolean);
  const exact = ids.find((id) => id.toLowerCase() === needle);
  if (exact) return exact;
  const partial = ids.filter((id) => id.toLowerCase().includes(needle));
  return partial.find((id) => !perTokenModel(candidate, id)) ?? partial[0];
}

/** The last band of every ladder: engines billed per token (API keys, the
 * gateway, metered billing). Ollama Cloud is used through a key but is a flat
 * plan, so it is a subscription (paidCandidate). */
export const keyBased = (candidate: EngineCandidate) => paidCandidate(candidate);

/** The subscription band walks engines in rung order, so a generated
 * ladder's spread across providers (spreadProviders) and a person's own
 * order both hold. Atomic Engine keeps the first place a rung gives it (the
 * Orchestrator's). */
const atomicFirst = (candidate: EngineCandidate) => (candidate.instanceId === ATOMIC_ENGINE_INSTANCE ? 0 : 1);

/** Why a rung's engine was passed over for this turn. */
export type LadderSkipReason =
  | "unavailable" | "signed-out" | "no-model" | "cannot-delegate" | "no-file-tools" | "chat-only" | "refused" | "approval" | "resting"
  // the person paused pay-per-use until a subscription is back (PayPerUseEpisodes)
  | "paused"
  // "Allow free models" is off (docs/specs/free-models-in-auto):
  // the free band is never tried
  | "free-off"
  // the engine's account is on the other side of the personal line: the
  // Private Bot runs only on personal accounts, every other bot only on
  // company ones (server/personal-bot.ts)
  | "owner"
  // a subscription bot runs only on its own provider's accounts
  // (server/subscription-bots.ts): every other engine is passed over
  | "provider"
  // failover only: this turn already ran on the engine, its model is not in
  // the class the turn needs, it is a local model the turn may not use, or
  // it is a pay-per-use key passed over while a subscription in another
  // class may still be free
  | "tried" | "class" | "local" | "key-later"
  // the turn's "Works on" place is one the engine cannot drive (canDriveComputer)
  | "computer"
  // Watch-Along pause and ask: the model does not read images (decision 12)
  | "images";

/** A computer a turn's engine must drive with its own tools: the bot's (or
 * the conversation's) explicit "Works on" place. Auto needs none, and the
 * Box needs none either: a turn there runs on the Box runner whatever the
 * bot's engine (turnInstance). */
export type TurnComputer = "local" | "vm" | "vps";

/** Whether an engine can work on the turn's computer: the one capability
 * test every engine choice applies (a ladder walk, failover, local mode), so
 * a turn is never placed on an engine its mount would then refuse. */
export function canDriveComputer(candidate: Pick<EngineCandidate, "driverKind" | "capabilities">, computer: TurnComputer | undefined): boolean {
  if (!computer) return true;
  if (computer === "local") return candidate.capabilities?.localComputerMcp === true;
  return candidate.driverKind !== "boxAgent" && candidate.capabilities?.computerMcp === true;
}

export interface LadderContext {
  /** The engines as last described (policy refusals already removed). */
  candidates: readonly EngineCandidate[];
  /** The orchestrator, and any Chief of Staff, must be able to reach
   * teammates (delegate_bot, create_bot). */
  needsDelegation: boolean;
  needsWorkspaceFiles?: boolean;
  /** The computer the turn must drive (canDriveComputer); an engine that
   * cannot is passed over like a signed-out one. */
  computer?: TurnComputer;
  /** A refusal specific to this turn: the engine is gone from the registry,
   * refused by policy, being reconfigured, or not allowed under the thread's
   * approval level. */
  refuse?: (candidate: EngineCandidate) => LadderSkipReason | undefined;
  /** An engine resting after a usage limit or a failed sign-in
   * (server/engine-rest.ts) is passed over like a signed-out one. The model
   * matters on an engine that runs many providers: one provider out of
   * credits rests alone. */
  resting?: (candidate: EngineCandidate, model: string) => boolean;
  /** The person paused pay-per-use: the key band is passed over. `own`: the bot's own account, a provider rung's first choice (rungAccounts). */
  keyBandPaused?: boolean; own?: string;
  /** "Allow free models" (docs/specs/free-models-in-auto): the free band is
   * walked only when this is true. */
  includeFree?: boolean;
  /** Failover's own test of a rung's model (resolveFailover): not an engine
   * this turn already tried, and in the class the turn needs. `named` is
   * false for a key-based engine no rung names. */
  accept?: (candidate: EngineCandidate, model: string, entry: LadderEntry, named: boolean) => LadderSkipReason | undefined;
}

export interface LadderChoice {
  selection: ModelSelection;
  candidate: EngineCandidate;
  /** Index of the rung that matched; the ladder's length for a key-based
   * engine no rung names. */
  step: number;
  band: "subscription" | "key" | "free";
}

export interface LadderResolution {
  choice?: LadderChoice;
  skipped: Array<{ step: number; instanceId: string; reason: LadderSkipReason; band: LadderChoice["band"] }>;
}

/** Walk a ladder in three bands. First the subscription engines its rungs
 * name, in rung order, and flat plans (Ollama Cloud) named or not; then, when
 * "Allow free models" is on, free accounts (Erick, 2026-12-29); then every
 * key-based engine (named first, then the rest). A rung on an engine that runs
 * many providers is in the band its model is paid in: a DeepInfra model on
 * Hermes is a key, a Nous Portal one a subscription. An engine is taken when
 * it is available, signed in, has a model, can delegate when the bot must,
 * is not refused for this turn and is not resting. When the stored selection
 * is on the chosen engine, in the same band, it is kept exactly (effort and
 * variant included), so a ladder that already agrees changes nothing. No
 * choice means the caller keeps the stored selection. */
export function resolveLadder(ladder: readonly LadderEntry[], stored: ModelSelection, context: LadderContext): LadderResolution {
  const skipped: LadderResolution["skipped"] = [];
  type Attempt = { step: number; entry: LadderEntry; candidate: EngineCandidate; band: LadderChoice["band"]; index: number };
  const subscription: Attempt[] = [];
  const free: Attempt[] = [], key: Attempt[] = [];
  // The engine the bot is already on goes first among equals.
  const storedFirst = (a: EngineCandidate, b: EngineCandidate) =>
    Number(b.instanceId === stored.instanceId) - Number(a.instanceId === stored.instanceId);
  for (const [step, entry] of ladder.entries()) {
    const matching = context.candidates.filter((candidate) => !keyBased(candidate) && !freeCandidate(candidate) && matchesEngine(entry, candidate));
    for (const candidate of rungAccounts(entry, matching.sort(storedFirst), (account) => context.refuse?.(account) ?? (engineHealth(account) === "ready" ? undefined : "signed-out"), context.own)) {
      const band = perTokenModel(candidate, entryModel(entry, candidate)) ? "key" : "subscription";
      (band === "key" ? key : subscription).push({ step, entry, candidate, band, index: context.candidates.indexOf(candidate) });
    }
  }
  const rungOf = (candidate: EngineCandidate) => {
    const step = ladder.findIndex((entry) => matchesEngine(entry, candidate) && entryModel(entry, candidate) !== undefined); // only a rung whose model it serves (a catalog run such as gpt-oss-120b must not leave a free account with no model)
    return step < 0 ? ladder.length : step;
  };
  const ownRung = (entry: LadderEntry | undefined, candidate: EngineCandidate): LadderEntry => // a same-driver rung naming a model this account lacks: its own default
    (entry && entryModel(entry, candidate) ? entry : { engine: candidate.instanceId });
  for (const [index, candidate] of context.candidates.entries()) {
    // Ollama Cloud and plans on OpenAI-compatible accounts (GitHub Copilot, coding plans) join every ladder's subscription band.
    const planAccount = candidate.driverKind === "openai-compat" && candidate.billing === "subscription";
    if ((candidate.driverKind === "ollamaCloud" || planAccount) && !keyBased(candidate) && !subscription.some((attempt) => attempt.candidate === candidate)) {
      subscription.push({ step: ladder.length, entry: { engine: candidate.instanceId }, candidate, band: "subscription", index });
    }
    // A free account joins every ladder by itself, as a key does; includeFree gates it below.
    const band = freeCandidate(candidate) ? "free" : "key";
    if (band === "key" && (!keyBased(candidate) || candidate.driverKind === "boxAgent")) continue;
    const step = rungOf(candidate);
    (band === "free" ? free : key).push({ step, entry: ownRung(ladder[step], candidate), candidate, band, index });
  }
  subscription.sort((a, b) => atomicFirst(a.candidate) - atomicFirst(b.candidate) || a.step - b.step);
  key.sort((a, b) => a.step - b.step || storedFirst(a.candidate, b.candidate) || a.index - b.index);
  free.sort((a, b) => Number(Boolean(a.candidate.keyless)) - Number(Boolean(b.candidate.keyless)) || a.step - b.step || storedFirst(a.candidate, b.candidate) || a.index - b.index);
  for (const { step, entry, candidate, band } of [...subscription, ...free, ...key]) {
    // "paused" names a key kept off this turn by policy alone: a key that could not take it anyway (signed out, resting, refused) keeps its real reason.
    const reason = band === "free" && !context.includeFree ? "free-off" : skipReason(entry, candidate, context, step < ladder.length) ?? (band === "key" && context.keyBandPaused ? "paused" : undefined);
    if (reason) {
      skipped.push({ step, instanceId: candidate.instanceId, reason, band });
      continue;
    }
    const model = entryModel(entry, candidate)!;
    const keep = canRetainLadderModel(entry, candidate, stored, context, band, step < ladder.length);
    return { choice: { selection: keep ? { ...stored } : { instanceId: candidate.instanceId, model }, candidate, step, band }, skipped };
  }
  return { skipped };
}

function skipReason(entry: LadderEntry, candidate: EngineCandidate, context: LadderContext, named: boolean): LadderSkipReason | undefined {
  const health = engineHealth(candidate);
  if (health !== "ready") return health === "signed-out" ? "signed-out" : "unavailable";
  const model = entryModel(entry, candidate);
  if (!model) return "no-model";
  if (candidate.capabilities?.chatOnly === true) return "chat-only";
  if (context.needsDelegation && candidate.capabilities?.agentsMcp !== true) return "cannot-delegate";
  if (context.needsWorkspaceFiles && !supportsWorkspaceFiles(candidate.driverKind)) return "no-file-tools";
  if (!canDriveComputer(candidate, context.computer)) return "computer";
  const refusal = context.refuse?.(candidate);
  if (refusal) return refusal;
  if (context.resting?.(candidate, model)) return "resting";
  return context.accept?.(candidate, model, entry, named);
}

export interface FailoverRequest {
  ladder: readonly LadderEntry[];
  /** The generated ladder of another class (classLadder), walked when the
   * turn moves to that class. */
  classLadder?: (modelClass: ModelClass) => readonly LadderEntry[];
  /** The ladder of the class one below, when no classLadder is given. */
  dropLadder?: readonly LadderEntry[];
  /** The selection the turn just failed on. */
  failed: ModelSelection;
  /** Candidates, delegation need, per-bot refusals (the personal line
   * included) and resting engines, exactly as a turn start would apply them. */
  context: LadderContext;
  /** What this turn already failed on (tried-routes.ts). */
  tried: ReadonlySet<string>;
  /** The class the turn needs. */
  modelClass: ModelClass;
  /** Whether the turn may leave its class: every turn may (Erick's rule,
   * 2026-10-02: every bot, pinned or not, falls to the next subscription the
   * person has); only Jev's same-class rerun passes false. */
  mayDrop: boolean;
  /** A model's class, when a source (or a person's override) grades it;
   * undefined when nothing does. */
  classOf: (candidate: EngineCandidate, model: string) => ModelClass | undefined;
  /** A model this machine serves. Graded with its class; taken after subscriptions, before a key. */
  isLocal?: (candidate: EngineCandidate, model: string) => boolean;
  /** Ignored. Locals are their own stage for every tier (Erick, 2026-12-22). */
  localAllowed?: boolean;
  avoidProviders?: ReadonlySet<string>;
}


export interface FailoverChoice extends LadderChoice { modelClass: ModelClass; dropped: boolean; }

export function failoverClassOrder(modelClass: ModelClass): ModelClass[] {
  const index = MODEL_CLASSES.indexOf(modelClass);
  return [modelClass, ...MODEL_CLASSES.slice(index + 1), ...MODEL_CLASSES.slice(0, index).reverse()];
}

/** Next engine after one ran out, signed out or stalled. Every subscription,
 * class by class, then local models graded in those classes, then free models
 * when "Allow free models" is on, then pay-per-use keys. A rung's class is
 * the one written on it, else the model's grade, else the class a ladder
 * vouched, else Añejo. `context.refuse` applies on every pass. */
export function resolveFailover(request: FailoverRequest): { choice?: FailoverChoice; skipped: LadderResolution["skipped"] } {
  const classes = request.mayDrop ? failoverClassOrder(request.modelClass) : [request.modelClass];
  const extras = failoverExtras(request.context.candidates, request.classOf, request.isLocal);
  // Each class's ladder, and how many of its first rungs are vouched for at
  // that class: the tier's own ladder for the class the turn needs (and, as
  // before, for the class just below when no ladder of its own is given).
  const ladderOf = (modelClass: ModelClass): { ladder: LadderEntry[]; vouched: number } => {
    const below = modelClass === classBelow(request.modelClass);
    const base = modelClass === request.modelClass ? request.ladder
      : request.classLadder?.(modelClass) ?? (below ? request.dropLadder ?? request.ladder : []);
    // The class's other models follow a ladder a person saved, which may name
    // only a few of them.
    const rest = base === request.ladder ? request.classLadder?.(modelClass) ?? [] : [];
    const seen = new Set([...base, ...rest].map(entryKey));
    return { ladder: [...base, ...rest.filter((entry) => !base.some((held) => entryKey(held) === entryKey(entry))), ...(extras.get(modelClass) ?? []).filter((entry) => !seen.has(entryKey(entry)))],
      vouched: base === request.ladder ? base.length : 0 };
  };
  const ladders = new Map(classes.map((modelClass) => [modelClass, ladderOf(modelClass)]));
  const avoidHosts = collectAvoidHosts(request.context.candidates, request.failed, request.tried, request.avoidProviders); const passes = avoidHosts.size > 0 ? [avoidHosts, undefined] : [undefined];
  const all: LadderResolution["skipped"] = []; let lastPassSkipped: LadderResolution["skipped"] | undefined;
  // Another company's plan first, then another account at the same company,
  // and only then a key: a paid key never goes ahead of a plan.
  for (const stage of ["subscription", "local", "free", "key"] as const) {
    for (const excludedHosts of passes) {
      for (const modelClass of classes) {
        const { ladder, vouched } = ladders.get(modelClass)!;
        const effective = (candidate: EngineCandidate, model: string, entry: LadderEntry | undefined, step: number): ModelClass =>
          entry?.modelClass ?? request.classOf(candidate, model) ?? (step < vouched ? modelClass : "Añejo");
        const accept: LadderContext["accept"] = (candidate, model, entry, named) => {
          if (wasTried(request.tried, candidate, model)) return "tried"; if (freeCandidate(candidate) !== (stage === "free")) return "key-later";
          const hosted = localModel(candidate, model) || request.isLocal?.(candidate, model) === true;
          const paid = keyBased(candidate) || perTokenModel(candidate, model);
          // key-later is weak, so a later stage can still take the engine.
          if (stage === "subscription" ? hosted || paid : stage === "local" ? !hosted : stage === "key" && (!paid || hosted)) return "key-later";
          if (excludedHosts && !hosted && !(named && entry?.anyAccount) && excludedHosts.has(hostingProvider(candidate, model))) return "key-later";
          const step = named ? ladder.indexOf(entry) : ladder.length;
          return request.context.accept?.(candidate, model, entry, named) ?? (effective(candidate, model, named ? entry : undefined, step) === modelClass ? undefined : "class");
        };
        const resolution = resolveLadder(ladder, request.failed, { ...request.context, accept });
        all.push(...resolution.skipped);
        if (!excludedHosts && stage === "key" && modelClass === request.modelClass) lastPassSkipped = resolution.skipped;
        if (resolution.choice) {
          const { choice } = resolution;
          const named = choice.step < ladder.length;
          const chosenClass = effective(choice.candidate, choice.selection.model, named ? ladder[choice.step] : undefined, choice.step);
          return { choice: { ...choice, modelClass: chosenClass, dropped: chosenClass !== request.modelClass }, skipped: mergeSkipped(all) };
        }
      }
    }
  }
  return { skipped: lastPassSkipped ? mergeSkipped([...lastPassSkipped, ...all]) : mergeSkipped(all) };
}

export const needsDelegation = (tier: BotTier, bot: { chiefOfStaff?: boolean; builtin?: string }): boolean => tier === "orchestrator" || Boolean(bot.chiefOfStaff) || bot.builtin === "chibi";
export const needsWorkspaceFiles = (tier: BotTier, bot?: { repoIds?: readonly string[] }): boolean => tier === "engineering" || Boolean(bot?.repoIds?.length);

export function engineLabel(candidates: readonly EngineCandidate[], selection: ModelSelection): string {
  const candidate = candidates.find((entry) => entry.instanceId === selection.instanceId);
  const name = candidate?.displayName ?? selection.instanceId;
  const model = candidate?.models.options.find((option) => option.id === selection.model)?.label ?? selection.model;
  return `${model && model !== name ? `${name} · ${model}` : name}${candidate && freeCandidate(candidate) ? " · free" : ""}`;
}

/** The account an engine is signed in to, as resting keys it. */
export const engineAccount = (candidate: EngineCandidate): string | undefined => candidate.snapshot.account?.email ?? candidate.snapshot.account?.organization;

/** One bot's rebalance preview row. `refuse` carries the same per-bot
 * refusals a turn would apply (policy, approval level). */
export function rebalanceRow(
  bot: { id: string; name: string; title: string; soul?: string; description?: string; builtin?: string; chiefOfStaff?: boolean;
    tier?: unknown; enginePin?: boolean; modelSelection: ModelSelection; repoIds?: readonly string[] },
  engineTiers: unknown,
  candidates: readonly EngineCandidate[],
  refuse?: LadderContext["refuse"],
  defaults: Ladders = DEFAULT_LADDERS,
): RebalanceRow {
  const ladders = engineTierLadders(engineTiers, defaults);
  const toEngine = (selection: ModelSelection): RebalanceEngine => ({ ...pick(selection), label: engineLabel(candidates, selection) });
  const proposals = Object.fromEntries(BOT_TIERS.map((tier) => {
    const choice = resolveLadder(ladders[tier], bot.modelSelection, { candidates, needsDelegation: needsDelegation(tier, bot), needsWorkspaceFiles: needsWorkspaceFiles(tier, bot), refuse }).choice;
    return [tier, choice ? toEngine(choice.selection) : null];
  })) as Record<BotTier, RebalanceEngine | null>;
  return {
    botId: bot.id, name: bot.name, current: toEngine(bot.modelSelection), tier: botTier(bot), pinned: bot.enginePin === true,
    proposedTier: deriveTier(bot), proposals, localOptions: localOptions(bot, candidates, refuse),
  };
}

/** Every local model the engines here list, once each, on the engine that
 * would run it for this bot: Atomic Engine first, then the first engine that
 * can, else the first that lists it, with why it cannot. */
export function localOptions(bot: { builtin?: string; chiefOfStaff?: boolean; tier?: unknown; name: string; title: string },
  candidates: readonly EngineCandidate[], refuse?: LadderContext["refuse"]): RebalanceLocalOption[] {
  const delegates = needsDelegation(botTier(bot), bot);
  const blocked = (candidate: EngineCandidate): RebalanceLocalOption["blocked"] =>
    candidate.capabilities?.chatOnly === true ? "chatOnly"
      : delegates && candidate.capabilities?.agentsMcp !== true ? "delegate"
      : refuse?.(candidate) ? "refused" : undefined;
  const engines = candidates.filter((candidate) => engineHealth(candidate) === "ready")
    .sort((a, b) => Number(b.instanceId === ATOMIC_ENGINE_INSTANCE) - Number(a.instanceId === ATOMIC_ENGINE_INSTANCE));
  const byModel = new Map<string, RebalanceLocalOption>();
  for (const candidate of engines) {
    for (const option of candidate.models.options) {
      if (!localModel(candidate, option.id)) continue;
      const reason = blocked(candidate);
      const held = byModel.get(option.id);
      if (held && (held.blocked === undefined || reason !== undefined)) continue;
      byModel.set(option.id, { instanceId: candidate.instanceId, model: option.id,
        label: `${option.label || option.id} (${candidate.displayName})`, ...(reason ? { blocked: reason } : {}) });
    }
  }
  return [...byModel.values()];
}

const pick = (selection: ModelSelection) => ({ instanceId: selection.instanceId, model: selection.model });

/** The last described engines, for a turn that must choose synchronously.
 * Every describe the server makes refreshes it; a turn that finds it old
 * asks for a refresh in the background and uses what it has. */
export class EngineSnapshotCache {
  private candidates: EngineCandidate[] | undefined;
  private at = 0;
  private refreshing: Promise<void> | undefined;
  private readonly load: () => Promise<EngineCandidate[]>;
  private readonly maxAgeMs: number;
  private readonly now: () => number;

  constructor(load: () => Promise<EngineCandidate[]>, maxAgeMs = 30_000, now = () => Date.now()) {
    this.load = load;
    this.maxAgeMs = maxAgeMs;
    this.now = now;
  }

  note(candidates: readonly EngineCandidate[]): void {
    this.candidates = [...candidates];
    this.at = this.now();
  }

  /** What is known now; undefined before the first describe. */
  current(): EngineCandidate[] | undefined {
    if (!this.candidates || this.now() - this.at > this.maxAgeMs) this.refresh();
    return this.candidates;
  }

  refresh(): Promise<void> {
    this.refreshing ??= this.load().then((candidates) => this.note(candidates), () => undefined)
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }
}
