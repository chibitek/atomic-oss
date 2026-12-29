// Resting engines (docs/chibitek/engine-tiers.md, "Automatic failover"): an
// engine that ran out of its usage allowance, or whose sign-in failed, rests
// for a while and every ladder passes over it. Rest is per engine instance
// and signed-in account, shared by every bot, and survives a restart
// (DATA_DIR/engine-rest.json, written atomically). On an engine that runs
// many providers (Hermes, Atomic Engine) a rest can name one provider, its
// `scope`: DeepInfra out of credits rests Hermes' DeepInfra models only.
//
//   usage_limited  until the reset time the provider reported (its own words
//                  kept as `resetText`), and never tried before it (`known:
//                  "stated"`); for a rolling window with no time ("Usage
//                  resets over a rolling 24-hour window"), until the window's
//                  end, the latest it can be (`computed`), with a silent
//                  probe for room after an hour, doubling after each probe
//                  that finds it still out and on each repeat of the limit
//                  within a day, never past the window's end; a probe that
//                  finds room ends the rest at once (`probed`); otherwise a
//                  cool-down of 30 minutes that doubles on each repeat
//                  within a day, capped at 5 hours (`estimated`)
//   rate_limited   a short rate limit that outlasted the driver's retries:
//                  until the provider's retry time, else 2 minutes doubling
//                  on each repeat within an hour, capped at 15 minutes
//   auth_failed    until the engine reports signed in again on a later
//                  registry refresh, or 30 minutes, whichever comes first;
//                  Settings shows "Needs sign-in"
//   auth_failed with a dead key (the provider said the API key expired or
//                  was revoked; signing in again will not fix it): until
//                  the key is replaced (Settings saves a new one) or a
//                  silent probe finds it working, at most 7 days; a refresh
//                  that merely sees the old key still configured does not
//                  end it. Settings says to replace the key
//   provider_error any other provider failure (OpenRouter-style: an
//                  unrecognised error moves the turn): a circuit breaker of
//                  1 minute, doubling on each repeat within an hour, capped
//                  at 2 hours, so a failing engine is not hammered
//   provider_error that only the person can end (`permanent`: the plan does
//                  not include the product, the model was retired;
//                  server/permanent-failure.ts): like a dead key, until a
//                  silent probe finds it working or the person clears it, at
//                  most 7 days. Waiting does not fix it, so the circuit
//                  breaker only sent more turns into it
//   stalled        the engine went fully silent mid-turn (the driver's idle
//                  guard stopped it): 10 minutes, doubling on each repeat
//                  within an hour, capped at 1 hour; Settings shows "Not
//                  responding"
//   simulated      10 minutes, from Settings' "Simulate out of tokens"
//
// The history keeps the last HISTORY_LIMIT rests: engine, account, provider
// scope, model, reason, the provider's reset words, the rest's end and
// whether the provider stated it, and when the engine next finished a turn
// after the rest (`backAt`, from noteBack).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import type { EngineRestBasis, EngineRestReason, EngineRestRecord, EngineRestState } from "../shared/engine-tiers.ts";

export const ENGINE_REST_FILE = "engine-rest.json";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const COOL_DOWN_BASE_MS = 30 * MINUTE_MS;
export const COOL_DOWN_CAP_MS = 5 * HOUR_MS;
export const AUTH_REST_MS = 30 * MINUTE_MS;
export const SIMULATED_REST_MS = 10 * MINUTE_MS;
export const STALL_REST_BASE_MS = 10 * MINUTE_MS;
export const STALL_REST_CAP_MS = HOUR_MS;
export const RATE_REST_BASE_MS = 2 * MINUTE_MS;
export const RATE_REST_CAP_MS = 15 * MINUTE_MS;
/** A permanent failure (a dead key, a plan without access, a retired model)
 * rests this long at most. */
export const KEY_EXPIRED_REST_MS = 7 * 24 * HOUR_MS;
/** The first silent probe of a permanent rest, before doubling. */
export const KEY_PROBE_BASE_MS = 30 * MINUTE_MS;
export const PROVIDER_ERROR_REST_BASE_MS = MINUTE_MS;
export const PROVIDER_ERROR_REST_CAP_MS = 2 * HOUR_MS;
/** A stated retry time for a short rate limit is trusted this far out. */
const RATE_REST_MAX_STATED_MS = HOUR_MS;
/** The first silent probe of a rolling-window rest, before doubling. */
export const PROBE_BASE_MS = HOUR_MS;
/** A stall is a repeat when the last one ended this recently: a stall is
 * usually a passing outage, so the doubling forgets sooner than a limit's. */
export const STALL_REPEAT_WINDOW_MS = HOUR_MS;
/** A limit hit again within this long of the last rest ending is a repeat,
 * and doubles the cool-down. */
export const REPEAT_WINDOW_MS = 24 * HOUR_MS;
/** A registry refresh this soon after a failed sign-in still carries the
 * cached "signed in" answer from before it; only a later one clears it. */
export const SIGN_IN_RECHECK_AFTER_MS = MINUTE_MS;
const HISTORY_LIMIT = 50;
/** The provider's reset words are kept to this length. */
const RESET_TEXT_MAX = 160;

/** Cool-down for the `count`th usage limit in a row without a reset time:
 * 30 minutes, doubling, capped at 5 hours. */
export function coolDownMs(count: number): number {
  const doublings = Math.max(0, Math.min(Math.floor(count) - 1, 16));
  return Math.min(COOL_DOWN_BASE_MS * 2 ** doublings, COOL_DOWN_CAP_MS);
}

/** Rest for the `count`th short rate limit in a row: 2 minutes, doubling,
 * capped at 15 minutes. */
export function rateRestMs(count: number): number {
  const doublings = Math.max(0, Math.min(Math.floor(count) - 1, 16));
  return Math.min(RATE_REST_BASE_MS * 2 ** doublings, RATE_REST_CAP_MS);
}

/** How long after a rolling-window limit (or a probe that found it still
 * out) the next silent probe runs: the base, doubling on each repeat of the
 * limit (`count`) and on each failed probe. The caller caps it at the
 * window's end. */
export function probeDelayMs(count: number, failedProbes: number, baseMs = PROBE_BASE_MS): number {
  const doublings = Math.max(0, Math.min(Math.floor(count) - 1 + Math.floor(failedProbes), 16));
  return baseMs * 2 ** doublings;
}

/** Circuit breaker for the `count`th unrecognised provider failure in a
 * row: 1 minute, doubling, capped at 2 hours: an engine that fails the
 * same way all day is benched for hours, not tried again every 15 minutes. */
export function providerErrorRestMs(count: number): number {
  const doublings = Math.max(0, Math.min(Math.floor(count) - 1, 16));
  return Math.min(PROVIDER_ERROR_REST_BASE_MS * 2 ** doublings, PROVIDER_ERROR_REST_CAP_MS);
}

/** Rest for the `count`th stall in a row: 10 minutes, doubling, capped at
 * an hour. */
export function stallRestMs(count: number): number {
  const doublings = Math.max(0, Math.min(Math.floor(count) - 1, 16));
  return Math.min(STALL_REST_BASE_MS * 2 ** doublings, STALL_REST_CAP_MS);
}

export interface EngineRestEntry {
  instanceId: string;
  /** The one provider it applies to, on an engine that runs many; absent
   * for the whole engine. */
  scope?: string;
  /** The signed-in account (email or organization) the rest applies to; an
   * engine signed in to another account is not resting. */
  account?: string;
  reason: EngineRestReason;
  since: number;
  until: number;
  /** Rests in a row (see REPEAT_WINDOW_MS), for the doubling cool-down. */
  count: number;
  needsSignIn?: boolean;
  /** The engine failed before accepting the prompt (session, gateway,
   * sign-in): the turn did not run on it, so it is not one of its tries. */
  setup?: boolean;
  /** Only the person can end what failed (server/permanent-failure.ts): the
   * rest lasts until a probe finds the engine working or the person fixes or
   * clears it, never just until a cool-down runs out. */
  permanent?: boolean;
  /** The permanent failure is the key itself, expired or revoked: only a new
   * key (or a probe that finds it working) ends the rest. */
  keyExpired?: boolean;
  /** auth_failed: what the engine said about its sign-in when it failed
   * (true: it claimed signed in), and whether a refresh since reported it
   * signed out. Only a sign-out then a sign-in ends the rest early. */
  reportedSignedIn?: boolean;
  sawSignedOut?: boolean;
  /** It went silent mid-turn: Settings says "Not responding". */
  notResponding?: boolean;
  /** The provider's own words, bounded, for the inspector and Settings. */
  message?: string;
  /** Set when it ended before `until`. */
  endedAt?: number;
  /** How `until` is known. */
  basis?: EngineRestBasis;
  /** A `computed` rest's next silent probe for room; absent when no probe
   * is left before `until`. */
  nextProbeAt?: number;
  /** Probes that found the engine still out. */
  probes?: number;
  /** The model the limit was hit on, which a probe asks. */
  model?: string;
}

interface RestFile {
  version: 1;
  entries: EngineRestEntry[];
  history: Array<Omit<EngineRestRecord, "label">>;
}

const keyOf = (instanceId: string, account?: string, scope?: string) => `${instanceId}\u0000${account ?? ""}\u0000${scope ?? ""}`;

export class EngineRestStore {
  private readonly path: string;
  private readonly now: () => number;
  private entries = new Map<string, EngineRestEntry>();
  private history: RestFile["history"] = [];

  private readonly probeBaseMs: number;

  constructor(dataDir: string, now: () => number = () => Date.now(), options: { probeBaseMs?: number } = {}) {
    this.path = join(dataDir, ENGINE_REST_FILE);
    this.now = now;
    this.probeBaseMs = options.probeBaseMs && options.probeBaseMs > 0 ? options.probeBaseMs : PROBE_BASE_MS;
    this.load();
  }

  /** The rest in force for this engine and account, if any: the whole
   * engine's, else, given a provider, that provider's. */
  /** `scopeOnly`: the scope never touches the engine's own account (a model
   * the engine's CLI sends to another host), so a whole-engine rest does not
   * apply to it. */
  resting(instanceId: string, account?: string, scope?: string, scopeOnly = false): EngineRestEntry | undefined {
    const inForce = (entry: EngineRestEntry | undefined) => (entry && !entry.endedAt && entry.until > this.now() ? entry : undefined);
    const whole = scope && scopeOnly ? undefined : inForce(this.entries.get(keyOf(instanceId, account)));
    return whole ?? (scope ? inForce(this.entries.get(keyOf(instanceId, account, scope))) : undefined);
  }

  /** Rest an engine, or one provider on it (`detail.scope`). A usage limit
   * rests it until `resetAt` when the provider gave one, else for the
   * doubling cool-down. */
  rest(instanceId: string, account: string | undefined, reason: EngineRestReason,
    detail: { resetAt?: number; resetText?: string; windowMs?: number; message?: string; scope?: string; model?: string; permanent?: boolean;
      reportedSignedIn?: boolean; setup?: boolean } = {}): EngineRestEntry {
    const now = this.now();
    const scope = detail.scope || undefined;
    const key = keyOf(instanceId, account, scope);
    const previous = this.entries.get(key);
    const lastEnd = previous ? Math.min(previous.endedAt ?? previous.until, previous.until) : undefined;
    const window = reason === "stalled" || reason === "rate_limited" || reason === "request_rejected" || reason === "provider_error"
      ? STALL_REPEAT_WINDOW_MS : REPEAT_WINDOW_MS;
    const repeat = previous !== undefined && previous.reason === reason && lastEnd !== undefined && now - lastEnd <= window;
    // Still resting (another thread hit the same limit at once): one rest.
    const active = previous && !previous.endedAt && previous.until > now ? previous : undefined;
    const count = active ? active.count : repeat ? previous!.count + 1 : 1;
    // Only the person can end it: the long rest, probed silently. A dead key
    // is the sign-in's form of it, and has its own words in Settings.
    const permanent = (reason === "auth_failed" || reason === "provider_error") &&
      (detail.permanent === true || active?.permanent === true || active?.keyExpired === true);
    const keyExpired = permanent && reason === "auth_failed";
    const limit = reason === "usage_limited" || reason === "rate_limited";
    const stated = limit && detail.resetAt !== undefined && detail.resetAt > now &&
      (reason === "usage_limited" || detail.resetAt - now <= RATE_REST_MAX_STATED_MS);
    // A rolling window with no time: rest to its end, the latest the
    // allowance can come back, and probe for room sooner.
    const rolling = reason === "usage_limited" && !stated && detail.windowMs !== undefined && detail.windowMs > 0;
    const until = reason === "simulated" ? now + SIMULATED_REST_MS
      : permanent ? now + KEY_EXPIRED_REST_MS
      : reason === "auth_failed" ? now + AUTH_REST_MS
      : reason === "provider_error" ? now + providerErrorRestMs(count)
      : reason === "stalled" || reason === "request_rejected" ? now + stallRestMs(count)
      : stated ? detail.resetAt!
      : rolling ? now + detail.windowMs!
      : reason === "rate_limited" ? now + rateRestMs(count)
      : now + coolDownMs(count);
    const basis: EngineRestBasis | undefined = !limit ? undefined : stated ? "stated" : rolling ? "computed" : "estimated";
    const restUntil = active ? Math.max(active.until, until) : until;
    const firstProbe = rolling ? now + probeDelayMs(count, 0, this.probeBaseMs)
      : permanent ? now + probeDelayMs(1, 0, KEY_PROBE_BASE_MS) : undefined;
    const nextProbeAt = active?.nextProbeAt ?? (firstProbe !== undefined && firstProbe < restUntil ? firstProbe : undefined);
    // What the log keeps about this limit beyond the entry itself.
    const facts = {
      ...(detail.model ? { model: detail.model.slice(0, 200) } : {}),
      ...((stated || rolling) && detail.resetText ? { resetText: detail.resetText.slice(0, RESET_TEXT_MAX) } : {}),
      ...(reason === "usage_limited" ? { resetStated: stated } : {}),
      ...(basis ? { known: basis } : {}),
    };
    const entry: EngineRestEntry = {
      instanceId, ...(scope ? { scope } : {}), ...(account ? { account } : {}), reason, since: active?.since ?? now,
      until: restUntil, count,
      ...(reason === "auth_failed" ? { needsSignIn: true } : {}),
      ...(detail.setup ? { setup: true } : {}),
      ...(permanent ? { permanent: true } : {}), ...(keyExpired ? { keyExpired: true } : {}),
      ...(reason === "auth_failed" && detail.reportedSignedIn !== undefined ? { reportedSignedIn: detail.reportedSignedIn } : {}),
      ...(reason === "auth_failed" && active?.sawSignedOut ? { sawSignedOut: true } : {}),
      ...(reason === "stalled" ? { notResponding: true } : {}),
      ...(detail.message ? { message: detail.message.slice(0, 300) } : {}),
      ...(basis ? { basis: active?.basis === "stated" ? "stated" : basis } : {}),
      ...(nextProbeAt !== undefined ? { nextProbeAt } : {}),
      ...(active?.probes ? { probes: active.probes } : {}),
      ...(detail.model ?? active?.model ? { model: (detail.model ?? active!.model)!.slice(0, 200) } : {}),
    };
    this.entries.set(key, entry);
    if (active) {
      const record = this.history.find((item) => item.instanceId === instanceId && item.account === account && item.scope === scope && item.at === active.since);
      if (record) {
        record.until = entry.until;
        // The first report without a time, then one with it: keep the stated one.
        if (stated && !record.resetStated) Object.assign(record, facts);
        else if (!record.model && facts.model) record.model = facts.model;
      }
    } else {
      this.history.unshift({ instanceId, ...(scope ? { scope } : {}), ...(account ? { account } : {}), reason, at: now, until: entry.until, ...facts });
      this.history.length = Math.min(this.history.length, HISTORY_LIMIT);
    }
    this.save();
    return entry;
  }

  /** Rests whose next silent probe is due. */
  dueProbes(): EngineRestEntry[] {
    const now = this.now();
    return this.active().filter((entry) => entry.nextProbeAt !== undefined && entry.nextProbeAt <= now);
  }

  /** A silent probe found the engine still out: the next one waits twice as
   * long, and none is scheduled past the rest's end (which then ends it). */
  probeFailed(entry: Pick<EngineRestEntry, "instanceId" | "account" | "scope">): EngineRestEntry | undefined {
    const current = this.entries.get(keyOf(entry.instanceId, entry.account, entry.scope));
    const now = this.now();
    if (!current || current.endedAt || current.until <= now) return undefined;
    current.probes = (current.probes ?? 0) + 1;
    const next = now + probeDelayMs(current.count, current.probes, current.permanent || current.keyExpired ? KEY_PROBE_BASE_MS : this.probeBaseMs);
    if (next < current.until) current.nextProbeAt = next;
    else delete current.nextProbeAt;
    const record = this.recordOf(current);
    if (record) record.probes = current.probes;
    this.save();
    return current;
  }

  /** A silent probe found room: the rest ends now, and the record says the
   * probe found it (`known: "probed"`). */
  probeSucceeded(entry: Pick<EngineRestEntry, "instanceId" | "account" | "scope">): boolean {
    const current = this.entries.get(keyOf(entry.instanceId, entry.account, entry.scope));
    const now = this.now();
    if (!current || current.endedAt || current.until <= now) return false;
    current.endedAt = now;
    current.basis = "probed";
    delete current.nextProbeAt;
    const record = this.recordOf(current);
    if (record) Object.assign(record, { endedAt: now, endedBy: "probe", known: "probed" });
    this.save();
    return true;
  }

  private recordOf(entry: EngineRestEntry) {
    return this.history.find((item) => item.instanceId === entry.instanceId && item.account === entry.account && item.scope === entry.scope &&
      item.at === entry.since);
  }

  /** End every rest on this engine (all accounts) now, whatever its reason.
   * `test`: a person ran Test on the account and the turn worked. */
  clear(instanceId: string, by: "person" | "signed-in" | "test" = "person"): boolean {
    const now = this.now();
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.instanceId !== instanceId || entry.endedAt || entry.until <= now) continue;
      entry.endedAt = now;
      changed = true;
      const record = this.history.find((item) => item.instanceId === instanceId && item.account === entry.account && item.scope === entry.scope &&
        item.at === entry.since);
      if (record) Object.assign(record, { endedAt: now, endedBy: by });
    }
    if (changed) this.save();
    return changed;
  }

  /** The engine finished a turn successfully: the latest rest of it that has
   * ended (by time, or cleared) is marked back at now, once. `scope` is the
   * provider the turn ran on, on an engine that runs many: a rest that named
   * another provider is not back. Returns whether a record changed. */
  noteBack(instanceId: string, account?: string, scope?: string): boolean {
    const now = this.now();
    const record = this.history.find((item) => item.instanceId === instanceId && item.account === account &&
      (item.scope === undefined || item.scope === scope));
    if (!record || record.backAt !== undefined || Math.min(record.endedAt ?? record.until, record.until) > now) return false;
    record.backAt = now;
    this.save();
    return true;
  }

  /** A registry refresh: an engine resting after a failed sign-in that now
   * reports signed in (on a refresh at least SIGN_IN_RECHECK_AFTER_MS after
   * the failure) is back. */
  noteEngines(engines: ReadonlyArray<{ instanceId: string; authenticated?: boolean; account?: string }>): void {
    const now = this.now();
    for (const engine of engines) {
      const entry = this.resting(engine.instanceId, engine.account);
      // The engine admitted it is signed out after the failure: the next
      // "signed in" is a real new sign-in, not the stale answer of an engine
      // whose provider keeps refusing it.
      if (engine.authenticated !== true) {
        if (entry?.reason === "auth_failed" && !entry.sawSignedOut) {
          entry.sawSignedOut = true;
          this.save();
        }
        continue;
      }
      // An engine that claimed to be signed in when its provider refused it
      // (Codex with a stale token: "401 Missing bearer") proves nothing by
      // claiming it again: its rest runs out on its own instead of ending at
      // the next refresh, so a broken account is not retried every turn.
      if (entry?.reason === "auth_failed" && !entry.sawSignedOut && entry.reportedSignedIn === true) continue;
      // A dead key still looks "signed in" (the key is configured): only a
      // new key, a sign-out then sign-in, or a probe that works ends that rest.
      if (entry?.reason === "auth_failed" && (!entry.keyExpired || entry.sawSignedOut) && now - entry.since >= SIGN_IN_RECHECK_AFTER_MS) {
        this.clear(engine.instanceId, "signed-in");
      }
    }
  }

  /** When the soonest of these engines' rests (any provider) ends; undefined
   * when none is resting. */
  earliestEnd(instanceIds: Iterable<string>): number | undefined {
    return this.soonestBack(instanceIds)?.until;
  }

  /** The rest among these engines' (any provider) that ends soonest. */
  soonestBack(instanceIds: Iterable<string>): EngineRestEntry | undefined {
    const wanted = new Set(instanceIds);
    return this.active().filter((entry) => wanted.has(entry.instanceId)).sort((a, b) => a.until - b.until)[0];
  }

  /** Every rest in force, for Settings and the ladders. */
  active(): EngineRestEntry[] {
    const now = this.now();
    return [...this.entries.values()].filter((entry) => !entry.endedAt && entry.until > now);
  }

  historyRecords(): RestFile["history"] {
    return this.history.map((record) => ({ ...record }));
  }

  /** The Settings shape of a rest in force. */
  static state(entry: EngineRestEntry): EngineRestState {
    return { reason: entry.reason, until: entry.until, ...(entry.needsSignIn ? { needsSignIn: true } : {}),
      ...(entry.keyExpired ? { keyExpired: true } : {}),
      ...(entry.notResponding ? { notResponding: true } : {}), ...(entry.basis ? { known: entry.basis } : {}),
      ...(entry.nextProbeAt !== undefined ? { nextProbeAt: entry.nextProbeAt } : {}) };
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Partial<RestFile>;
      for (const entry of Array.isArray(raw.entries) ? raw.entries : []) {
        if (!validEntry(entry)) continue;
        this.entries.set(keyOf(entry.instanceId, entry.account, entry.scope), entry);
      }
      this.history = (Array.isArray(raw.history) ? raw.history : []).filter(validRecord).slice(0, HISTORY_LIMIT);
    } catch (error) {
      console.error(`engine-rest: ignoring unreadable ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private save(): void {
    // Rests that ended over a day ago no longer count toward a repeat.
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (Math.min(entry.endedAt ?? entry.until, entry.until) < now - REPEAT_WINDOW_MS) this.entries.delete(key);
    }
    const file: RestFile = { version: 1, entries: [...this.entries.values()], history: this.history };
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      // Bookkeeping must never fail the turn: the rest still holds in memory.
      console.error(`engine-rest: could not save ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

const REASONS = new Set<string>(["usage_limited", "auth_failed", "stalled", "rate_limited", "request_rejected", "provider_error", "simulated"]);
const BASES = new Set<string>(["stated", "computed", "probed", "estimated"]);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function validEntry(value: unknown): value is EngineRestEntry {
  const entry = value as EngineRestEntry;
  return Boolean(entry) && typeof entry.instanceId === "string" && entry.instanceId.length > 0 &&
    (entry.account === undefined || typeof entry.account === "string") && (entry.scope === undefined || typeof entry.scope === "string") &&
    REASONS.has(entry.reason) &&
    finite(entry.since) && finite(entry.until) && finite(entry.count) && (entry.endedAt === undefined || finite(entry.endedAt)) &&
    (entry.basis === undefined || BASES.has(entry.basis)) && (entry.nextProbeAt === undefined || finite(entry.nextProbeAt)) &&
    (entry.probes === undefined || finite(entry.probes)) && (entry.model === undefined || typeof entry.model === "string") &&
    (entry.keyExpired === undefined || typeof entry.keyExpired === "boolean") && (entry.permanent === undefined || typeof entry.permanent === "boolean") &&
    (entry.reportedSignedIn === undefined || typeof entry.reportedSignedIn === "boolean") &&
    (entry.sawSignedOut === undefined || typeof entry.sawSignedOut === "boolean");
}

const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const text = (max: number) => (value: unknown) => typeof value === "string" && value.length <= max;

function validRecord(value: unknown): value is RestFile["history"][number] {
  const record = value as RestFile["history"][number];
  return Boolean(record) && typeof record.instanceId === "string" && REASONS.has(record.reason) && finite(record.at) && finite(record.until) &&
    optional(record.account, text(500)) && optional(record.scope, text(200)) && optional(record.endedAt, finite) &&
    optional(record.endedBy, (by) => by === "person" || by === "signed-in" || by === "probe" || by === "test") &&
    optional(record.known, (known) => typeof known === "string" && BASES.has(known)) && optional(record.probes, finite) &&
    optional(record.model, text(200)) && optional(record.resetText, text(RESET_TEXT_MAX)) &&
    optional(record.resetStated, (stated) => typeof stated === "boolean") && optional(record.backAt, finite);
}
