// MCP servers the user already declared in their own Codex config.
//
// Custom MCP servers reach codex as `-c mcp_servers.<name>.…` overrides, and
// codex merges an override into any same-named table in config.toml. A stdio
// command laid over a remote `url` entry is "invalid configuration": codex
// falls back to defaults, config/read fails, and the whole turn dies before
// the model is even asked. Mounting a colliding server under a name of its
// own keeps both definitions usable.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseTomlLite } from "../toml-lite.ts";
import { writeMcpAuthSignal, type McpAuthSignalKind } from "../mcp-auth-signal.ts";
import { mcpAuthSignalDir } from "../mcp-gate-config.ts";

const HEADER = /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))[ \t]*[.\]]/gm;

export interface CodexUserMcpServer {
  /** How codex reaches it: a `url` (streamable HTTP) or a stdio `command`.
   * null when the entry names neither or both, which codex itself rejects. */
  transport: "http" | "stdio" | null;
  /** false when the person already switched it off in config.toml. */
  enabled: boolean;
}

/** Names declared as `[mcp_servers.<name>]` (or a sub-table of one). */
export function mcpServerNamesInToml(toml: string): Set<string> {
  const names = new Set<string>();
  for (const match of toml.matchAll(HEADER)) {
    const name = match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : match[2] ?? match[3];
    if (name) names.add(name);
  }
  return names;
}

/** Every server in a Codex config.toml, with its transport and switch. A
 * header the parser could not read still counts as a name (so a custom
 * server never collides with it), with no transport known. */
export function mcpServersInToml(toml: string): Map<string, CodexUserMcpServer> {
  const servers = new Map<string, CodexUserMcpServer>();
  for (const name of mcpServerNamesInToml(toml)) servers.set(name, { transport: null, enabled: true });
  const tables = parseTomlLite(toml).mcp_servers;
  if (!tables || typeof tables !== "object" || Array.isArray(tables)) return servers;
  for (const [name, raw] of Object.entries(tables)) {
    const entry: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const url = typeof entry.url === "string";
    const command = typeof entry.command === "string";
    servers.set(name, {
      transport: url && !command ? "http" : command && !url ? "stdio" : null,
      enabled: entry.enabled !== false,
    });
  }
  return servers;
}

/** The Codex home a child launched with this environment, in this working
 * folder, loads config.toml from. Codex resolves a relative CODEX_HOME
 * against its own working folder, which is the child's, not this server's. */
export function codexHomeFor(env: Record<string, string | undefined>, cwd?: string): string {
  const configured = env.CODEX_HOME;
  if (configured) return isAbsolute(configured) ? configured : resolve(cwd ?? process.cwd(), configured);
  return join(env.HOME || env.USERPROFILE || homedir(), ".codex");
}

/** Servers in the config.toml of the Codex home this child will use. */
export function codexConfigMcpServers(env: Record<string, string | undefined>, cwd?: string): Map<string, CodexUserMcpServer> {
  try {
    return mcpServersInToml(readFileSync(join(codexHomeFor(env, cwd), "config.toml"), "utf8"));
  } catch {
    return new Map();
  }
}

/** Stand-in transports for a server switched off for one child. Never
 * started (the entry is disabled), so never contacted or run. */
export const DISABLED_MCP_URL = "http://127.0.0.1:9/atomic-disabled";
export const DISABLED_MCP_COMMAND = "atomic-disabled";

/** `-c` overrides that keep the person's own config.toml servers from
 * starting in this app-server. Codex merges `-c mcp_servers={}` into the
 * table instead of replacing it, so each server is switched off by name.
 *
 * Each override carries a transport of the same kind as the person's entry.
 * When any layer of codex's config fails to load, the app-server retries
 * with built-in defaults plus these overrides alone; a bare `enabled=false`
 * is then a server with no transport, that retry fails too ("invalid
 * transport in mcp_servers.<name>") and codex exits before the turn. With a
 * transport the retry loads, and on a healthy config it only replaces the
 * address of a server that is off anyway.
 *
 * Left alone: a server already off (nothing to do, and no table to add), an
 * entry with no readable transport (a stand-in could clash with it), and a
 * quoted name (codex 0.154 refuses to start on a quoted override key). */
export function codexUserMcpOffArgs(servers: ReadonlyMap<string, CodexUserMcpServer>): string[] {
  const args: string[] = [];
  for (const [name, server] of servers) {
    if (!server.enabled || !server.transport || !/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const prefix = `mcp_servers.${name}`;
    const transport = server.transport === "http"
      ? `${prefix}.url=${JSON.stringify(DISABLED_MCP_URL)}`
      : `${prefix}.command=${JSON.stringify(DISABLED_MCP_COMMAND)}`;
    args.push("-c", transport, "-c", `${prefix}.enabled=false`);
  }
  return args;
}

/** The name to mount a custom server under: its own, unless the user's Codex
 * config already has a server by that name. */
export function mountedMcpServerName(name: string, taken: { has(name: string): boolean }): string {
  if (!taken.has(name)) return name;
  let candidate = `${name}_openmausbot`;
  for (let i = 2; taken.has(candidate); i++) candidate = `${name}_openmausbot${i}`;
  return candidate;
}

/** Codex starts every MCP server itself and reports each start
 * (`mcpServer/startupStatus/updated`). A failed server never fails the turn
 * there (Codex carries on without it, after up to 30 s for one that never
 * answers), but nothing told the harness, so every later turn on every engine
 * paid for it again. One of the person's servers is now reported like a gate
 * reports it (server/mcp-health.ts); Atomic's own mounts are not. */
export function noteCodexMcpStartup(params: unknown, configuredByMountName: ReadonlyMap<string, string>,
  report: (name: string, kind: McpAuthSignalKind) => void = (name, kind) => writeMcpAuthSignal(mcpAuthSignalDir(), { name, kind, at: Date.now(), threadId }), threadId?: string, deferFailure = false): void {
  const update = params && typeof params === "object" ? params as { name?: unknown; status?: unknown; failureReason?: unknown } : {};
  const name = typeof update.name === "string" ? configuredByMountName.get(update.name) : undefined;
  if (!name) return;
  if (update.status === "ready") report(name, "ok");
  else if (update.status === "failed" && (!deferFailure || update.failureReason === "reauthenticationRequired")) report(name, update.failureReason === "reauthenticationRequired" ? "sign-in-required" : "start-failed");
}
