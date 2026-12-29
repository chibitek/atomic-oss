// Which configured MCP servers are broken for a reason other than a sign-in:
// the program would not start or never answered (`start-failed`), or it died
// in the middle of a session (`crashed`).
//
// One broken server must never take a bot down with it. Every engine mounts
// the same servers, so a server that fails every turn would fail every engine
// of the class in turn and failover could not help. A failing server is left
// out of turns for a while instead (2 minutes, then 10, 30, and hourly after
// that), every other server keeps mounting, and the first answer it gives
// clears it. The person sees one plain line under the server in Settings and
// the log gets one line per failure; nothing is said in the chat.
//
// Several servers that fail to start within seconds of each other are one
// event, not several broken servers: the computer was busy, asleep or offline,
// and every gate hit its start timeout together. That event gets a short
// retry and does not climb the back-off, so it cannot leave a bot without its
// tools for ten minutes or an hour because of one bad moment.
//
// Kept on disk (DATA_DIR/mcp-health.json, written atomically), so an update
// or a restart does not forget a failing server and make the first turns wait
// on it again. An entry belongs to the server as it was configured: a server
// whose command, arguments or address were edited starts clean.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import type { McpServerSpec } from "./contracts.ts";
import { MCP_FAILURE_REASONS, type McpAuthSignal, type McpFailureDetail } from "./mcp-auth-signal.ts";
import { mcpServerFingerprint } from "./mcp-tool-hints.ts";

// What Settings says under a server an engine left out for its session cap
// (drivers/acp/mcp-limit.ts), next to what it says for a server that failed.
export { engineLimitNotice } from "./drivers/acp/mcp-limit.ts";

export const MCP_FAILURE_BACKOFF_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000] as const;

/** Servers failing to start this close together are one event. */
export const MCP_STORM_WINDOW_MS = 60_000;
/** How many different servers make it an event rather than coincidence. */
export const MCP_STORM_MIN_SERVERS = 4;
/** Retry delay after such an event. */
export const MCP_STORM_RETRY_MS = 30_000;
/** A server that fails inside an event this many times in a row is treated as
 * broken on its own after that. */
const MAX_STORM_RETRIES = 2;
/** A server that has not failed for this long starts clean after a restart
 * (and one removed from the settings stops being carried in the file). */
const KEEP_MS = 7 * 24 * 60 * 60_000;

export type McpFailureKind = "start-failed" | "crashed";

interface Entry {
  fingerprint: string;
  kind: McpFailureKind;
  failures: number;
  lastFailureAt: number;
  retryAt: number;
  detail?: McpFailureDetail;
  /** Failed together with other servers, and retried early for it. */
  storm: boolean;
  stormRetries: number;
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** One stored entry, or undefined for anything this store could not have
 * written: the file is read back as a foreign input. A wait longer than the
 * longest back-off, or a failure dated after `now` (a clock that was ahead),
 * must not leave a server out for days. */
function storedEntry(raw: unknown, now: number): [string, Entry] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { name, fingerprint, kind, failures, lastFailureAt, retryAt, detail, storm, stormRetries } = raw as Record<string, unknown>;
  if (typeof name !== "string" || !name || typeof fingerprint !== "string" || (kind !== "start-failed" && kind !== "crashed")) return undefined;
  if (!count(failures) || !count(stormRetries) || !count(lastFailureAt) || !count(retryAt) || typeof storm !== "boolean") return undefined;
  if (lastFailureAt > now || now - lastFailureAt > KEEP_MS || retryAt - lastFailureAt > MCP_FAILURE_BACKOFF_MS[MCP_FAILURE_BACKOFF_MS.length - 1]!) return undefined;
  const { reason, code } = (detail && typeof detail === "object" ? detail : {}) as { reason?: unknown; code?: unknown };
  const known = MCP_FAILURE_REASONS.find((candidate) => candidate === reason);
  return [name, {
    fingerprint, kind, failures, lastFailureAt, retryAt, storm, stormRetries,
    ...(known ? { detail: { reason: known, ...(typeof code === "number" && Number.isInteger(code) ? { code } : {}) } } : {}),
  }];
}

const formatTime = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Plain words for why a start failed; never anything a server printed. */
export function describeMcpFailure(detail: McpFailureDetail | undefined, startTimeoutSeconds = 25): string | undefined {
  switch (detail?.reason) {
    case "timeout": return "it did not answer within " + startTimeoutSeconds + " seconds";
    case "exited": return detail.code === undefined ? "its program stopped right after starting" : "its program stopped with exit code " + detail.code;
    case "could-not-run": return "its program could not be started (the command is missing or not allowed to run)";
    case "no-tools": return "it answered but could not list its tools";
    case "discovery-failed": return "it failed Atomic's connection check";
    default: return undefined;
  }
}

export class McpHealthStore {
  private readonly servers = new Map<string, Entry>();
  /** When each server last failed to start, for spotting several at once. */
  private readonly recentStarts = new Map<string, number>();
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly path: string | undefined;
  private stormLoggedAt = Number.NEGATIVE_INFINITY;

  /** `path`: where the entries are kept between runs; without it they live
   * in memory only. */
  constructor(options: { now?: () => number; log?: (line: string) => void; path?: string } = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.error(line));
    this.path = options.path;
    this.load();
  }

  /** A missing, unreadable or foreign file means nothing is known. */
  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as { servers?: unknown } | null;
      for (const stored of Array.isArray(raw?.servers) ? raw.servers : []) {
        const entry = storedEntry(stored, this.now());
        if (entry) this.servers.set(entry[0], entry[1]);
      }
    } catch (error) {
      this.log("[mcp] ignoring unreadable " + this.path + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }

  private save(): void {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const servers = [...this.servers].map(([name, entry]) => ({ name, ...entry }));
      writeFileAtomic(this.path, JSON.stringify({ version: 1, servers }, null, 2) + "\n", { mode: 0o600 });
    } catch (error) {
      // Bookkeeping must never fail a turn: the back-off still holds in memory.
      this.log("[mcp] could not save " + this.path + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }

  /** The entry for this exact server; an edited server starts clean. */
  private entry(name: string, spec?: McpServerSpec): Entry | undefined {
    const entry = this.servers.get(name);
    if (entry && spec && entry.fingerprint !== mcpServerFingerprint(spec)) {
      this.servers.delete(name);
      this.recentStarts.delete(name);
      this.save();
      return undefined;
    }
    return entry;
  }

  /** May a turn start this server now? */
  mountable(name: string, spec: McpServerSpec): boolean {
    const entry = this.entry(name, spec);
    return !entry || this.now() >= entry.retryAt;
  }

  /** The server would not start, or died mid-session. Failures from starts
   * that began while it was already waiting (several bots at once) count
   * once. */
  noteFailed(name: string, spec: McpServerSpec, kind: McpFailureKind, at = this.now(), detail?: McpFailureDetail): boolean {
    const entry = this.entry(name, spec);
    if (entry && at < entry.retryAt) return false;

    let storm = false;
    if (kind === "start-failed") {
      for (const [other, when] of this.recentStarts) if (at - when > MCP_STORM_WINDOW_MS) this.recentStarts.delete(other);
      this.recentStarts.set(name, at);
      storm = this.recentStarts.size >= MCP_STORM_MIN_SERVERS;
    }
    const stormRetries = entry?.stormRetries ?? 0;
    const early = storm && stormRetries < MAX_STORM_RETRIES;

    const failures = (entry?.failures ?? 0) + (early ? 0 : 1);
    const wait = early ? MCP_STORM_RETRY_MS : MCP_FAILURE_BACKOFF_MS[Math.min(failures, MCP_FAILURE_BACKOFF_MS.length) - 1]!;
    const retryAt = at + wait;
    this.servers.set(name, {
      fingerprint: mcpServerFingerprint(spec), kind, failures, lastFailureAt: at, retryAt,
      ...(detail ? { detail } : {}), storm: early, stormRetries: stormRetries + (early ? 1 : 0),
    });
    const why = describeMcpFailure(detail);
    this.log("[mcp] \"" + name + "\" " + (kind === "crashed" ? "stopped during a turn" : "would not start") + "; turns run without it until " + formatTime(retryAt) + (why ? " (" + why + ")" : ""));
    if (early) this.settleStorm(name, at);
    this.save();
    return true;
  }

  /** The server that just failed made it four: the ones that failed in the
   * same moment were not broken on their own either, so they get the short
   * retry and are not counted as a failure. */
  private settleStorm(current: string, at: number): void {
    for (const [name, when] of this.recentStarts) {
      const entry = this.servers.get(name);
      if (name === current || !entry || entry.storm || entry.kind !== "start-failed" || entry.lastFailureAt !== when) continue;
      if (entry.stormRetries >= MAX_STORM_RETRIES) continue;
      this.servers.set(name, { ...entry, storm: true, stormRetries: entry.stormRetries + 1, failures: Math.max(0, entry.failures - 1), retryAt: Math.min(entry.retryAt, entry.lastFailureAt + MCP_STORM_RETRY_MS) });
    }
    if (at - this.stormLoggedAt > MCP_STORM_WINDOW_MS) {
      this.stormLoggedAt = at;
      this.log("[mcp] " + this.recentStarts.size + " servers would not start within " + Math.round(MCP_STORM_WINDOW_MS / 1000) + " s of each other; the computer was probably busy, asleep or offline, so they are retried in " + Math.round(MCP_STORM_RETRY_MS / 1000) + " s");
    }
  }

  /** The server answered: whatever was wrong is over. An answer from a start
   * that began before a later failure does not clear that failure. */
  noteOk(name: string, at = this.now()): void {
    const entry = this.servers.get(name);
    if (!entry || at < entry.lastFailureAt) return;
    this.servers.delete(name);
    this.recentStarts.delete(name);
    this.save();
    this.log("[mcp] \"" + name + "\" is working again");
  }

  /** The one line Settings shows under a failing server, or undefined. */
  notice(name: string, spec?: McpServerSpec): string | undefined {
    const entry = this.entry(name, spec);
    if (!entry) return undefined;
    const what = entry.kind === "crashed" ? "stopped working during a bot's turn" : "would not start";
    const when = this.now() >= entry.retryAt ? "Atomic tries it again on the next turn." : "Atomic tries it again at " + formatTime(entry.retryAt) + ".";
    const why = describeMcpFailure(entry.detail);
    const together = entry.storm ? " Several servers failed at the same moment, so this is probably the computer being busy, asleep or offline." : "";
    return "This server " + what + ", so bots are working without it for now. " + when + (why ? " Last attempt: " + why + "." : "") + together + " Check its command and settings if this keeps happening.";
  }

  /** Why a server is left out of turns right now, or undefined when it mounts. */
  unavailableKind(name: string, spec: McpServerSpec): McpFailureKind | undefined {
    const entry = this.entry(name, spec);
    return entry && this.now() < entry.retryAt ? entry.kind : undefined;
  }

  /** Apply what gates and the chat runtime reported, in order. `specs` are
   * the servers as configured now; a signal for a removed server is dropped.
   * Returns the signals that recorded a new failure (a repeat inside the
   * backoff window is not one), so the harness can raise one incident each. */
  ingest(signals: readonly McpAuthSignal[], specs: Record<string, McpServerSpec>): McpAuthSignal[] {
    const fresh: McpAuthSignal[] = [];
    for (const signal of signals) {
      const spec = specs[signal.name];
      if (!spec) continue;
      if (signal.kind === "ok") this.noteOk(signal.name, signal.at);
      else if ((signal.kind === "start-failed" || signal.kind === "crashed") && this.noteFailed(signal.name, spec, signal.kind, signal.at, signal.detail)) fresh.push(signal);
    }
    return fresh;
  }
}
