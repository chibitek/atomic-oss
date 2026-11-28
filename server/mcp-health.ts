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
// Kept in memory: a restart tries every server again once.
import type { McpServerSpec } from "./contracts.ts";
import type { McpAuthSignal } from "./mcp-auth-signal.ts";
import { mcpServerFingerprint } from "./mcp-tool-hints.ts";

export const MCP_FAILURE_BACKOFF_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000] as const;

export type McpFailureKind = "start-failed" | "crashed";

interface Entry {
  fingerprint: string;
  kind: McpFailureKind;
  failures: number;
  lastFailureAt: number;
  retryAt: number;
}

const formatTime = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export class McpHealthStore {
  private readonly servers = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(options: { now?: () => number; log?: (line: string) => void } = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.error(line));
  }

  /** The entry for this exact server; an edited server starts clean. */
  private entry(name: string, spec?: McpServerSpec): Entry | undefined {
    const entry = this.servers.get(name);
    if (entry && spec && entry.fingerprint !== mcpServerFingerprint(spec)) {
      this.servers.delete(name);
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
  noteFailed(name: string, spec: McpServerSpec, kind: McpFailureKind, at = this.now()): boolean {
    const entry = this.entry(name, spec);
    if (entry && at < entry.retryAt) return false;
    const failures = (entry?.failures ?? 0) + 1;
    const wait = MCP_FAILURE_BACKOFF_MS[Math.min(failures, MCP_FAILURE_BACKOFF_MS.length) - 1]!;
    const retryAt = at + wait;
    this.servers.set(name, { fingerprint: mcpServerFingerprint(spec), kind, failures, lastFailureAt: at, retryAt });
    this.log(`[mcp] "${name}" ${kind === "crashed" ? "stopped during a turn" : "would not start"}; turns run without it until ${formatTime(retryAt)}`);
    return true;
  }

  /** The server answered: whatever was wrong is over. An answer from a start
   * that began before a later failure does not clear that failure. */
  noteOk(name: string, at = this.now()): void {
    const entry = this.servers.get(name);
    if (!entry || at < entry.lastFailureAt) return;
    this.servers.delete(name);
    this.log(`[mcp] "${name}" is working again`);
  }

  /** The one line Settings shows under a failing server, or undefined. */
  notice(name: string, spec?: McpServerSpec): string | undefined {
    const entry = this.entry(name, spec);
    if (!entry) return undefined;
    const what = entry.kind === "crashed" ? "stopped working during a bot's turn" : "would not start";
    const when = this.now() >= entry.retryAt ? "Atomic tries it again on the next turn." : `Atomic tries it again at ${formatTime(entry.retryAt)}.`;
    return `This server ${what}, so bots are working without it for now. ${when} Check its command and settings if this keeps happening.`;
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
      else if ((signal.kind === "start-failed" || signal.kind === "crashed") && this.noteFailed(signal.name, spec, signal.kind, signal.at)) fresh.push(signal);
    }
    return fresh;
  }
}
