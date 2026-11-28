// Read-only MCP tools from the person's own servers skip the approval card.
//
// MCP servers describe each tool in tools/list, including the standard
// annotations: `readOnlyHint` (the tool does not modify its environment) and
// `destructiveHint` (a write may destroy data). A server the person added to
// Plugins → MCP servers is one they chose to trust with a running process or
// their token, so its own claim that a tool only reads is honoured for that
// server, per server, behind a switch that is on by default and can be turned
// off ("Skip approval for read-only tools"). Everything else still asks:
// writes, destructive tools, tools with no annotations, tools whose hints are
// not known yet, built-in or project servers, and host-computer control.
//
// Where the hints come from, in order of preference:
//   1. The driver that ran tools/list itself attaches them to the ask
//      (pi, the Chat Completions runtime, Codex when its approval metadata
//      carries them).
//   2. This store: what the Test button or a background probe at turn start
//      last saw from that exact server (Claude and ACP engines run the
//      server inside the CLI, so the harness never sees their tools/list).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { McpServerSpec } from "./contracts.ts";
import { MCP_TOOL_NAME as TOOL_NAME } from "../shared/mcp-tool-ref.ts";
import { mcpRemoteTarget } from "./mcp-remote-bridge.ts";
import { STIKI_BEARER_HEADER_ARG } from "./chibitek-mcp-credentials.ts";

/** The standard MCP tool annotations the approval decision reads. */
export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** One tool call on a named server, as a driver or a label identifies it. */
export interface McpToolRef {
  server: string;
  tool: string;
  annotations?: McpToolAnnotations;
}

const HINT_KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
const SNAKE: Record<(typeof HINT_KEYS)[number], string> = {
  readOnlyHint: "read_only_hint",
  destructiveHint: "destructive_hint",
  idempotentHint: "idempotent_hint",
  openWorldHint: "open_world_hint",
};

/** The boolean hints from a tool's `annotations` object (camelCase, as MCP
 * sends them, or snake_case, as Codex's approval metadata does). Anything
 * that is not a boolean is dropped: a hint is a claim, never a string. */
export function toolAnnotations(raw: unknown): McpToolAnnotations | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const out: McpToolAnnotations = {};
  for (const key of HINT_KEYS) {
    const value = record[key] ?? record[SNAKE[key]];
    if (typeof value === "boolean") out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Read-only means the server says so explicitly and does not also call it
 * destructive. No annotations, or any doubt, means the tool asks. */
export function isReadOnlyMcpTool(annotations: McpToolAnnotations | undefined): boolean {
  return annotations?.readOnlyHint === true && annotations.destructiveHint !== true;
}

/** The Chibitek sign-in's header (server/chibitek-mcp-credentials.ts) is a
 * credential, not a different server: a signed-in start is the same server. */
function withoutStikiHeader(args: string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--header" && args[index + 1] === STIKI_BEARER_HEADER_ARG) {
      index += 1;
      continue;
    }
    out.push(args[index]!);
  }
  return out;
}

/** Identifies a server's transport target, never its credentials: hints
 * learned from one command or address are not reused for another server
 * that was later given the same name. */
export function mcpServerFingerprint(spec: McpServerSpec): string {
  // An mcp-remote bridge is the same server whether it runs through npx or
  // Atomic's bundled copy (server/mcp-remote-bridge.ts starts the latter).
  const bridge = "url" in spec ? null : mcpRemoteTarget(spec);
  const target = "url" in spec
    ? { type: spec.type, url: spec.url }
    : bridge ? { mcpRemote: bridge.url, args: withoutStikiHeader(bridge.extraArgs) } : { command: spec.command, args: spec.args };
  return createHash("sha256").update(JSON.stringify(target)).digest("hex").slice(0, 32);
}

interface StoredServerHints {
  fingerprint: string;
  updatedAt: number;
  tools: Record<string, McpToolAnnotations>;
}

interface StoredHints {
  version: 1;
  servers: Record<string, StoredServerHints>;
}

/** Hints older than this are not trusted at all: a tool that changed from a
 * read to a write must not keep skipping the card for long. */
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** A turn start re-probes a server whose hints are older than this. */
const REFRESH_AFTER_MS = 60 * 60_000;
/** A failed probe is not retried on every turn. */
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
const MAX_TOOLS = 500;
const MAX_CONCURRENT_PROBES = 2;

type Probe = (spec: McpServerSpec) => Promise<{ ok: true; tools: Array<{ name: string; annotations?: McpToolAnnotations }> } | { ok: false }>;

/** The per-server tool hints this machine has seen, kept in one 0600 file in
 * the data directory so a restart does not re-probe every server. */
export class McpToolHintStore {
  private data: StoredHints | null = null;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly failedAt = new Map<string, number>();
  private probing = 0;
  private readonly file: string;
  private readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  private load(): StoredHints {
    if (this.data) return this.data;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      parsed = null;
    }
    const servers = parsed && typeof parsed === "object" && (parsed as StoredHints).version === 1
      && (parsed as StoredHints).servers && typeof (parsed as StoredHints).servers === "object"
      ? (parsed as StoredHints).servers
      : {};
    this.data = { version: 1, servers };
    return this.data;
  }

  private save(): void {
    const data = this.load();
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      // The in-memory copy still serves this process; a failed write only
      // costs a re-probe after the next restart.
    }
  }

  /** Remember what one server's tools/list said. Tools without hints are
   * kept as unannotated, which is what makes them ask. */
  record(server: string, spec: McpServerSpec, tools: ReadonlyArray<{ name: string; annotations?: unknown }>): void {
    const hints: Record<string, McpToolAnnotations> = {};
    for (const tool of tools.slice(0, MAX_TOOLS)) {
      if (typeof tool?.name !== "string" || !TOOL_NAME.test(tool.name)) continue;
      hints[tool.name] = toolAnnotations(tool.annotations) ?? {};
    }
    this.load().servers[server] = { fingerprint: mcpServerFingerprint(spec), updatedAt: this.now(), tools: hints };
    this.failedAt.delete(server);
    this.save();
  }

  /** The hints for one tool of one server, or undefined when they are not
   * known for this exact server or are too old to trust. */
  lookup(server: string, spec: McpServerSpec, tool: string): McpToolAnnotations | undefined {
    const entry = this.load().servers[server];
    if (!entry || entry.fingerprint !== mcpServerFingerprint(spec)) return undefined;
    if (this.now() - entry.updatedAt > MAX_AGE_MS) return undefined;
    return Object.hasOwn(entry.tools, tool) ? entry.tools[tool] : undefined;
  }

  /** Whether this exact server has ever answered tools/list here: for a
   * sign-in bridge, that means the person has signed in at least once. */
  seen(server: string, spec: McpServerSpec): boolean {
    const entry = this.load().servers[server];
    return Boolean(entry && entry.fingerprint === mcpServerFingerprint(spec));
  }

  private needsRefresh(server: string, spec: McpServerSpec): boolean {
    const failed = this.failedAt.get(server);
    if (failed !== undefined && this.now() - failed < RETRY_AFTER_FAILURE_MS) return false;
    const entry = this.load().servers[server];
    return !entry || entry.fingerprint !== mcpServerFingerprint(spec) || this.now() - entry.updatedAt > REFRESH_AFTER_MS;
  }

  /** Probe, in the background, each listed server whose hints are missing or
   * stale, at most two at a time. Returns once those probes settle (callers
   * at turn start do not wait on it). */
  async warm(servers: Record<string, McpServerSpec>, probe: Probe): Promise<void> {
    const work: Promise<void>[] = [];
    for (const [name, spec] of Object.entries(servers)) {
      if (!this.needsRefresh(name, spec)) continue;
      const key = `${name}:${mcpServerFingerprint(spec)}`;
      const running = this.inFlight.get(key);
      if (running) {
        work.push(running);
        continue;
      }
      if (this.probing >= MAX_CONCURRENT_PROBES) continue;
      this.probing += 1;
      const task = probe(spec)
        .then((result) => {
          if (result.ok) this.record(name, spec, result.tools);
          else this.failedAt.set(name, this.now());
        })
        .catch(() => {
          this.failedAt.set(name, this.now());
        })
        .finally(() => {
          this.probing -= 1;
          this.inFlight.delete(key);
        });
      this.inFlight.set(key, task);
      work.push(task);
    }
    await Promise.all(work);
  }
}

/** The one decision: may this ask skip the card as a read-only tool call?
 * `servers` are the person's configured servers this bot's engine was given
 * for the turn; `autoAllow` is each server's "Skip approval for read-only
 * tools" switch. */
export function readOnlyToolAllowed(input: {
  ref: McpToolRef | null | undefined;
  servers: Record<string, McpServerSpec>;
  autoAllow: (server: string) => boolean;
  hints: Pick<McpToolHintStore, "lookup">;
}): boolean {
  const { ref, servers } = input;
  if (!ref || !Object.hasOwn(servers, ref.server)) return false;
  if (!input.autoAllow(ref.server)) return false;
  const annotations = ref.annotations ?? input.hints.lookup(ref.server, servers[ref.server]!, ref.tool);
  return isReadOnlyMcpTool(annotations);
}
