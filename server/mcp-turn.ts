import { recoverMcpCatalog } from "./mcp-recovery.ts";
import { probeMcpServer, probeRetryable, type McpProbeResult } from "./mcp-probe.ts";
// Turn-boundary discovery recovery and explicit blocked-work reporting.
import type { McpServerSpec } from "./contracts.ts";
import { drainMcpAuthSignals } from "./mcp-auth-signal.ts";
import type { McpAuthStateStore } from "./mcp-auth-state.ts";
import type { McpFailureKind, McpHealthStore } from "./mcp-health.ts";
import { mcpServerFingerprint } from "./mcp-tool-hints.ts";

export interface McpUnavailable { name: string; kind: McpFailureKind | "sign-in-required" }

export interface McpTurnDeps {
  auth: McpAuthStateStore;
  health: McpHealthStore;
  /** where gates and the chat runtime drop their signals */
  signalDir: () => string;
  /** the servers as configured now */
  specs: () => Record<string, McpServerSpec>;
  /** servers newly unavailable for a turn, reported together once as one
   * quiet notice; the detail is plain, with no error text. `name` lists the
   * connectors (comma separated), so callers can dedupe by server rather
   * than by the wording of the detail. Discovery never sets toolCallFailed. */
  reportUnavailable: (threadId: string, detail: string, name: string, reason?: string, toolCallFailed?: boolean) => void;
  /** one quiet notice per thread and set of connectors per window (default 10 min) */
  noticeWindowMs?: number;
  probe?: typeof probeMcpServer;
  /** pauses before each retry of a failed discovery (default 5 s, then 20 s) */
  waits?: readonly number[];
  /** how long one attended discovery attempt may take (default 15 s) */
  probeTimeoutMs?: number;
  /** how many connectors are started at once for discovery (default 6) */
  probeConcurrency?: number;
  /** a connector that answered this recently is mounted without being started
   * again for discovery (default 5 min) */
  okTtlMs?: number;
  /** one line per failed attempt, naming the connector and the plain reason */
  log?: (line: string) => void;
  /** a first attempt failed and the turn is retrying; `held` names the
   * connectors that have failed so far, each with its plain reason */
  waiting?: (threadId: string, held?: ReadonlyArray<{ name: string; reason: string }>) => void;
  /** `waiting` reaches one thread at most once per window (default 10 min):
   * concurrent and back-to-back turns sharing a recovery do not stack notes */
  waitingWindowMs?: number;
  now?: () => number;
  /** a start signed in with the Chibitek session needed a sign-in: true when
   * the caller refreshes the token instead (server/chibitek-mcp-credentials.ts),
   * so the sign-in back-off is not applied */
  credentialRefused?: (name: string, spec: McpServerSpec) => boolean;
}

export interface McpPrepareOptions {
  /** One discovery attempt, no 30 s / 90 s waits, and never queue behind a
   * recovery another turn is already running: unattended work (routines,
   * incident reports, a Chief's retry) goes on without a connector rather
   * than stalling minutes per turn. */
  quick?: boolean;
}

/** One connector's discovery, shared by every turn that needs it at once. */
interface McpRecoveryFlight {
  waiters: number;
  announced: boolean;
  threads: Set<string>;
  name: string;
  /** the plain reason of the latest failed attempt; never server output */
  lastError?: string;
  result: Promise<McpProbeResult | undefined>;
}

const STOP_POLL_MS = 250;
/** Discovery starts a program per connector. On a busy Mac a cold start can
 * take longer than the old 8 s, so an attended turn gives each attempt more
 * room, and the first retry comes quickly because the first start has warmed
 * the package cache. Unattended work keeps the short single attempt. Only a
 * slow start or a timeout is retried: a connector that answers with something
 * that is not a tools list, or cannot run at all, would fail every attempt the
 * same way and held the turn for all three (mcp-probe.ts, probeRetryable). */
const TURN_WAITS = [5_000, 20_000] as const;
const ATTENDED_PROBE_TIMEOUT_MS = 15_000;
const PROBE_CONCURRENCY = 6;
const OK_TTL_MS = 5 * 60_000;

/** At most `limit` of the returned wrapper's tasks run at once. */
function limiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try { return await task(); }
    finally {
      const next = queue.shift();
      if (next) next(); else active--;
    }
  };
}

/** `promise`, or undefined as soon as `stopped()` turns true. */
async function unlessStopped<T>(promise: Promise<T>, stopped: () => boolean): Promise<T | undefined> {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = new Promise<undefined>((resolve) => {
    timer = setInterval(() => { if (stopped()) resolve(undefined); }, STOP_POLL_MS);
  });
  try {
    return await Promise.race([promise, stop]);
  } finally {
    clearInterval(timer);
  }
}

export function mcpTurnPolicy(deps: McpTurnDeps) {
  const flights = new Map<string, McpRecoveryFlight>();
  const waitedAt = new Map<string, number>();
  /** connector -> when it last answered discovery, and as which configuration */
  const answeredAt = new Map<string, { fingerprint: string; at: number }>();
  const probeSlot = limiter(Math.max(1, deps.probeConcurrency ?? PROBE_CONCURRENCY));
  const log = deps.log ?? ((line: string) => console.error(line));
  const clock = () => (deps.now ?? Date.now)();
  /** thread + connectors -> when that quiet notice was last posted */
  const noticedAt = new Map<string, number>();
  /** Report several unavailable connectors as one quiet notice, at most once
   * per thread and set of connectors per window. */
  const reportGroup = (threadId: string, held: ReadonlyArray<{ name: string; reason?: string }>) => {
    if (!held.length) return;
    const names = [...new Set(held.map((entry) => entry.name))].sort();
    const key = threadId + "\u0000" + names.join(",");
    const now = clock();
    const last = noticedAt.get(key);
    if (last !== undefined && now - last < (deps.noticeWindowMs ?? 10 * 60_000)) return;
    noticedAt.set(key, now);
    const reasons = held.filter((entry) => entry.reason).map((entry) => "- " + entry.name + ": " + entry.reason);
    const detail = mcpUnavailableNotice(names);
    deps.reportUnavailable(threadId, detail, names.join(", "), reasons.length ? reasons.join("\n") : undefined);
  };
  const noteWaiting = (threadId: string) => {
    const now = clock();
    const last = waitedAt.get(threadId);
    if (last !== undefined && now - last < (deps.waitingWindowMs ?? 10 * 60_000)) return;
    waitedAt.set(threadId, now);
    const held = [...flights.values()]
      .filter((flight) => flight.announced && flight.lastError !== undefined && flight.threads.has(threadId))
      .map((flight) => ({ name: flight.name, reason: flight.lastError! }));
    deps.waiting?.(threadId, held);
  };

  /** Run (or join) the recovery of one connector. The outcome is booked in
   * the health and sign-in stores once, by the flight, not by each turn. */
  const startFlight = (key: string, name: string, spec: McpServerSpec, quick: boolean, threadId: string): McpRecoveryFlight => {
    // the starting turn is its first waiter, before the first cancellation check
    const flight: McpRecoveryFlight = { waiters: 1, announced: false, threads: new Set([threadId]), name, result: Promise.resolve(undefined) };
    flight.result = recoverMcpCatalog<McpProbeResult>({
      // nobody is waiting any more: stop retrying
      cancelled: () => flight.waiters === 0,
      waits: quick ? [] : deps.waits ?? TURN_WAITS,
      check: () => probeSlot(async (): Promise<McpProbeResult> => {
        let result: McpProbeResult;
        try { result = await (deps.probe ?? probeMcpServer)(spec, quick ? undefined : deps.probeTimeoutMs ?? ATTENDED_PROBE_TIMEOUT_MS); }
        catch { result = { ok: false, error: "Connector discovery failed" }; }
        flight.lastError = result.ok ? undefined : result.error;
        if (!result.ok) log("[mcp] \"" + name + "\" discovery attempt failed: " + result.error);
        return result;
      }),
      ready: (value) => value.ok,
      // a failure the same start would repeat is not tried again within the turn
      retryable: probeRetryable,
      waiting: () => {
        flight.announced = true;
        for (const threadId of flight.threads) noteWaiting(threadId);
      },
    }).then((result) => {
      if (!result) return result;
      if (result.ok) { answeredAt.set(name, { fingerprint: mcpServerFingerprint(spec), at: clock() }); deps.health.noteOk(name); deps.auth.noteOk(name); }
      else if (result.signInRequired) { if (!deps.credentialRefused?.(name, spec)) deps.auth.noteSignInRequired(name, spec); }
      else deps.health.noteFailed(name, spec, "start-failed", undefined, { reason: "discovery-failed" });
      return result;
    }).finally(() => { if (flights.get(key) === flight) flights.delete(key); });
    flights.set(key, flight);
    return flight;
  };

  return {
    /** Check only servers already permitted for this bot. Sign-in gates remain
     * authoritative; discovery never opens a browser or invokes a tool.
     * Concurrent turns share one recovery per connector. */
    async prepare(servers: Record<string, McpServerSpec>, threadId: string, cancelled: () => boolean, current: () => Record<string, McpServerSpec> = () => servers, options: McpPrepareOptions = {}): Promise<Record<string, McpServerSpec>> {
      const mounted: Record<string, McpServerSpec> = {};
      // Connectors that failed discovery during this turn. Connectors already
      // known to need sign-in or backing off are left out quietly: their state
      // is in Settings > Marketplace > MCP servers, and the model is told in
      // its system context (customMcpPrompt), so no per-turn chat notice.
      const failedNow: Array<{ name: string; reason?: string }> = [];
      await Promise.all(Object.entries(servers).map(async ([name, spec]) => {
        const stopped = () => cancelled() || JSON.stringify(current()[name]) !== JSON.stringify(spec);
        if (stopped()) return;
        if (!deps.auth.mountable(name, spec)) return;
        if (!deps.health.mountable(name, spec)) return;
        const key = `${name}\u0000${mcpServerFingerprint(spec)}`;
        // It answered a moment ago: starting every connector again at the top
        // of every turn is what made a busy Mac time out, so mount it as is.
        const answered = answeredAt.get(name);
        if (answered && answered.fingerprint === mcpServerFingerprint(spec) && clock() - answered.at < (deps.okTtlMs ?? OK_TTL_MS)) {
          mounted[name] = spec;
          return;
        }
        let flight = flights.get(key);
        if (flight && options.quick) {
          // another turn is already reconnecting it: unattended work does not queue behind that
          return;
        }
        if (flight) {
          flight.waiters++;
          flight.threads.add(threadId);
          // joined after the first attempt failed: this thread hears it too
          if (flight.announced) noteWaiting(threadId);
        } else {
          flight = startFlight(key, name, spec, options.quick === true, threadId);
        }
        const joined = flight;
        let result: McpProbeResult | undefined;
        try {
          result = await unlessStopped(joined.result, stopped);
        } finally {
          joined.waiters--;
          joined.threads.delete(threadId);
        }
        if (!result || stopped()) return;
        if (result.ok) {
          mounted[name] = spec;
        } else {
          failedNow.push({ name, reason: result.signInRequired ? "needs sign-in" : result.error });
        }
      }));
      if (!cancelled()) reportGroup(threadId, failedNow);
      return mounted;
    },
    /** Fold in what gates and the chat runtime reported since the last look. */
    sync(): void {
      const signals = drainMcpAuthSignals(deps.signalDir());
      if (!signals.length) return;
      // a connector that failed or died is no longer "answered a moment ago"
      for (const signal of signals) if (signal.kind !== "ok") answeredAt.delete(signal.name);
      const specs = deps.specs();
      const refused = (signal: (typeof signals)[number]) =>
        signal.kind === "sign-in-required" && Boolean(specs[signal.name]) && deps.credentialRefused?.(signal.name, specs[signal.name]!) === true;
      deps.auth.ingest(signals.filter((signal) => !refused(signal)), specs);
      const changed = new Set(deps.health.ingest(signals, specs));
      // one quiet notice per thread for everything that broke, not one per connector
      const byThread = new Map<string, { held: Array<{ name: string; reason?: string }>; toolCallFailed: boolean }>();
      for (const signal of signals) {
        if (signal.kind === "ok" || !specs[signal.name] || (!changed.has(signal) && !signal.toolCallFailed)) continue;
        if (!signal.threadId) continue;
        const group = byThread.get(signal.threadId) ?? { held: [], toolCallFailed: false };
        if (!group.held.some((entry) => entry.name === signal.name)) group.held.push({ name: signal.name, reason: signal.kind === "crashed" ? "stopped during the turn" : signal.kind === "sign-in-required" ? "needs sign-in" : "would not start" });
        group.toolCallFailed ||= Boolean(signal.toolCallFailed);
        byThread.set(signal.threadId, group);
      }
      for (const [threadId, group] of byThread) {
        if (group.toolCallFailed) {
          // a tool call really failed against the connector: routines must hear it
          const names = [...new Set(group.held.map((entry) => entry.name))].sort();
          deps.reportUnavailable(threadId, mcpUnavailableNotice(names), names.join(", "), undefined, true);
        } else reportGroup(threadId, group.held);
      }
    },
    /** The servers one turn starts: `servers` minus any whose sign-in is
     * backing off or stopped, or that lately would not start or crashed. */
    mountable(servers: Record<string, McpServerSpec>): Record<string, McpServerSpec> {
      return Object.fromEntries(Object.entries(servers).filter(([name, spec]) => deps.auth.mountable(name, spec) && deps.health.mountable(name, spec)));
    },
    /** The ones left out for being broken, so the model is told in one line. */
    unavailable(servers: Record<string, McpServerSpec>): McpUnavailable[] {
      return Object.entries(servers).flatMap(([name, spec]): McpUnavailable[] => { const kind = !deps.auth.mountable(name, spec) ? "sign-in-required" : deps.health.unavailableKind(name, spec); return kind ? [{ name, kind }] : []; });
    },
  };
}

/** The chat note for a turn that is retrying discovery. It is progress, not a
 * failed call: it names the slow connectors and says what happens next. */
export function mcpRetryNote(held: ReadonlyArray<{ name: string; reason: string }> = []): { name: string; ok: true; summary: string; output: string } {
  const names = held.map((entry) => entry.name);
  const name = names.length ? "Checking connectors: retrying " + names.join(", ") : "Checking connectors: retrying a slow one";
  const reasons = held.map((entry) => "- " + entry.name + ": " + entry.reason);
  const output = [
    "A connector did not answer Atomic's check on the first try, so Atomic is retrying before it starts your request (up to three attempts). This is usually a busy Mac, not a broken connector.",
    ...(reasons.length ? ["", ...reasons] : []),
    "",
    "If it still fails, your request continues without that connector and says which one.",
  ].join("\n");
  return { name, ok: true, summary: name, output };
}

/** The chat note for connectors left out of a turn. It is a status notice,
 * not a failed tool call: it names the connectors once and says the request
 * continues without them. */
export function mcpUnavailableNotice(names: readonly string[]): string {
  const list = names.map((name) => '"' + name + '"').join(", ");
  return names.length === 1
    ? "The " + list + " connector is unavailable, so this request continues without it. Check it in Settings > Marketplace > MCP servers."
    : names.length + " connectors are unavailable (" + list + "), so this request continues without them. Check them in Settings > Marketplace > MCP servers.";
}
