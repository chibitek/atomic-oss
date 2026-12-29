// Which configured MCP servers a turn may start, by their sign-in state.
//
// Missing browser sign-in is a stable unavailable state, not a failed login.
// Background starts never retry OAuth; Settings Reconnect clears the state
// only after the connector answers successfully.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { McpServerSpec } from "./contracts.ts";
import type { McpAuthSignal } from "./mcp-auth-signal.ts";
import { mcpServerFingerprint } from "./mcp-tool-hints.ts";

export type McpAuthStatus = "backoff" | "needs-reconnect";

/** What Settings is told about one server. Absent: nothing is wrong. */
export interface McpAuthView {
  status: McpAuthStatus;
  failures: number;
  /** backoff: when a background start may try again (epoch ms). */
  retryAt?: number;
}

interface Entry {
  fingerprint: string;
  failures: number;
  lastFailureAt: number;
  retryAt?: number;
  needsReconnect?: true;
}

interface Stored {
  version: 1;
  servers: Record<string, Entry>;
}

export class McpAuthStateStore {
  private cache: Stored | undefined;

  private readonly file: string;
  private readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  private load(): Stored {
    if (this.cache) return this.cache;
    let stored: Stored = { version: 1, servers: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Stored>;
      if (parsed?.version === 1 && parsed.servers && typeof parsed.servers === "object") {
        stored = { version: 1, servers: {} };
        for (const [name, entry] of Object.entries(parsed.servers)) {
          if (entry && typeof entry.fingerprint === "string" && Number.isInteger(entry.failures) && entry.failures > 0) {
            stored.servers[name] = { fingerprint: entry.fingerprint, failures: 1, lastFailureAt: entry.lastFailureAt, needsReconnect: true };
          }
        }
      }
    } catch {
      /* no file yet, or unreadable: every server starts clean */
    }
    this.cache = stored;
    return stored;
  }

  private save(): void {
    const stored = this.load();
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      /* kept in memory for this run */
    }
  }

  /** The entry for this exact server; an edited server starts clean. */
  private entry(name: string, spec?: McpServerSpec): Entry | undefined {
    const servers = this.load().servers;
    const entry = servers[name];
    if (!entry) return undefined;
    if (spec && entry.fingerprint !== mcpServerFingerprint(spec)) {
      delete servers[name];
      this.save();
      return undefined;
    }
    return entry;
  }

  /** May a background start (turn, sweep, tool-hint check) run it now? */
  mountable(name: string, spec: McpServerSpec): boolean {
    const entry = this.entry(name, spec);
    if (!entry) return true;
    if (entry.needsReconnect) return false;
    return entry.retryAt === undefined || this.now() >= entry.retryAt;
  }

  /** Missing sign-in is recorded once, without escalating background retries. */
  noteSignInRequired(name: string, spec: McpServerSpec, at = this.now()): void {
    const entry = this.entry(name, spec);
    if (entry?.needsReconnect) return;
    this.load().servers[name] = {
      fingerprint: mcpServerFingerprint(spec), failures: 1,
      lastFailureAt: at, needsReconnect: true,
    };
    this.save();
  }

  /** A person's Reconnect did not finish: stop until they try again. */
  markNeedsReconnect(name: string, spec: McpServerSpec, at = this.now()): void {
    this.load().servers[name] = {
      fingerprint: mcpServerFingerprint(spec),
      failures: 1,
      lastFailureAt: at,
      needsReconnect: true,
    };
    this.save();
  }

  /** The server answered: whatever was wrong is over. */
  noteOk(name: string): void {
    const servers = this.load().servers;
    if (!servers[name]) return;
    delete servers[name];
    this.save();
  }

  /** What Settings shows for this server. */
  view(name: string, spec?: McpServerSpec): McpAuthView | undefined {
    const entry = this.entry(name, spec);
    if (!entry) return undefined;
    if (entry.needsReconnect) return { status: "needs-reconnect", failures: entry.failures };
    if (entry.retryAt === undefined) return undefined;
    return { status: "backoff", failures: entry.failures, retryAt: entry.retryAt };
  }

  /** Apply what gates reported, in order. `specs` are the servers as they
   * are configured now; a signal for a server since removed is dropped. */
  ingest(signals: McpAuthSignal[], specs: Record<string, McpServerSpec>): void {
    for (const signal of signals) {
      const spec = specs[signal.name];
      if (!spec) continue;
      if (signal.kind === "ok") {
        // An answer from a start that began before a later failure does not
        // clear that failure.
        const entry = this.entry(signal.name, spec);
        if (entry && signal.at < entry.lastFailureAt) continue;
        this.noteOk(signal.name);
      } else if (signal.kind === "sign-in-required") {
        this.noteSignInRequired(signal.name, spec, signal.at);
      }
    }
  }
}
