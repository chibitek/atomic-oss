// "Import from your other AI tools": find the MCP servers this machine's
// other agent tools already know about, so the person can add them to Atomic
// in a few clicks instead of copying config blocks by hand.
//
// Read-only and tolerant: every source is one file in its tool's standard
// location; a missing, unreadable or malformed file is reported as such and
// the rest still load. Nothing is imported, started or connected here.
//
// Two views of the same scan, kept apart on purpose:
//   scanMcpSources()   the full definitions, secrets included. Used only on
//                      the server, to write the entries the person selects.
//   publicDetected()   what the renderer may see: names, transport, a masked
//                      target, which sources had it, whether it is already
//                      added, and the NAMES of environment variables and
//                      headers, never their values.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parse as parseYaml } from "yaml";

import type { McpServerSpec } from "./contracts.ts";
import { isRemoteMcpServer, mcpServerNameError, parseMcpServerMutation, parseStoredMcpServer, slugMcpName, type StoredMcpServer } from "./mcp-registry.ts";
import { parseTomlLite } from "./toml-lite.ts";

export type McpSourceId =
  | "claude-code"
  | "claude-desktop"
  | "codex"
  | "cursor"
  | "qwen"
  | "gemini"
  | "antigravity"
  | "opencode"
  | "hermes"
  | "atomic-engine"
  | "windsurf"
  | "vscode";

type SourceFormat = "claude-code" | "mcp-servers" | "gemini" | "codex" | "opencode" | "hermes" | "vscode";

interface SourceFile {
  id: McpSourceId;
  /** A product name, shown as-is in every language. */
  label: string;
  path: string;
  format: SourceFormat;
}

/** Why part of a definition was not carried over. The renderer words it. */
export type ImportNote =
  | { code: "envFromEnvironment"; keys: string[] }
  | { code: "placeholder"; keys: string[] }
  | { code: "disabledInSource" };

interface FoundServer {
  name: string;
  spec: McpServerSpec;
  notes: ImportNote[];
  source: { id: McpSourceId; label: string; detail?: string };
}

export interface ScannedServer {
  /** Stable for one transport target, so a selection survives a re-scan. */
  id: string;
  name: string;
  spec: McpServerSpec;
  notes: ImportNote[];
  sources: Array<{ id: McpSourceId; label: string; detail?: string }>;
}

export interface SourceStatus {
  id: McpSourceId;
  label: string;
  path: string;
  state: "found" | "missing" | "unreadable";
  servers: number;
}

export interface DetectedMcpServer {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  /** The URL, or the command line, with anything credential-like masked. */
  target: string;
  envKeys: string[];
  headerKeys: string[];
  sources: Array<{ id: McpSourceId; label: string; detail?: string }>;
  /** Already in Atomic's MCP servers under this name (same target). */
  alreadyAdded?: string;
  notes: ImportNote[];
}

/** Where each tool keeps its MCP servers, for this platform. */
export function mcpSourceFiles(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): SourceFile[] {
  const appData = platform === "win32"
    ? env.APPDATA || join(home, "AppData", "Roaming")
    : platform === "darwin"
      ? join(home, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || join(home, ".config");
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, ".config");
  return [
    { id: "claude-code", label: "Claude Code", path: join(home, ".claude.json"), format: "claude-code" },
    { id: "claude-desktop", label: "Claude Desktop", path: join(appData, "Claude", "claude_desktop_config.json"), format: "mcp-servers" },
    { id: "codex", label: "Codex", path: join(env.CODEX_HOME || join(home, ".codex"), "config.toml"), format: "codex" },
    { id: "cursor", label: "Cursor", path: join(home, ".cursor", "mcp.json"), format: "mcp-servers" },
    { id: "qwen", label: "Qwen Code", path: join(home, ".qwen", "settings.json"), format: "gemini" },
    { id: "gemini", label: "Gemini CLI", path: join(home, ".gemini", "settings.json"), format: "gemini" },
    { id: "antigravity", label: "Antigravity", path: join(home, ".gemini", "antigravity", "mcp_config.json"), format: "mcp-servers" },
    { id: "opencode", label: "OpenCode", path: join(xdgConfig, "opencode", "opencode.json"), format: "opencode" },
    { id: "hermes", label: "Hermes", path: join(home, ".hermes", "config.yaml"), format: "hermes" },
    { id: "atomic-engine", label: "Atomic Engine", path: join(home, ".atomic", "config.yaml"), format: "hermes" },
    { id: "windsurf", label: "Windsurf", path: join(home, ".codeium", "windsurf", "mcp_config.json"), format: "mcp-servers" },
    { id: "vscode", label: "VS Code", path: join(appData, "Code", "User", "mcp.json"), format: "vscode" },
  ];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const PLACEHOLDER = /\$\{[^}]*\}|\{env:[^}]*\}/;

/** String values only; a value that is a placeholder for something the
 * other tool resolves at run time (`${input:token}`, `${GITHUB_TOKEN}`,
 * `{env:X}`) cannot be carried over and is noted instead. */
function stringMap(value: unknown, notes: ImportNote[]): Record<string, string> {
  const out: Record<string, string> = {};
  const placeholders: string[] = [];
  for (const [key, item] of Object.entries(record(value) ?? {})) {
    if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") continue;
    const text = String(item);
    if (PLACEHOLDER.test(text)) placeholders.push(key);
    else out[key] = text;
  }
  if (placeholders.length) notes.push({ code: "placeholder", keys: placeholders });
  return out;
}

function remote(type: "http" | "sse", url: string, headers: Record<string, string>): McpServerSpec {
  return { type, url, headers };
}

function stdio(command: string, args: string[], env: Record<string, string>): McpServerSpec {
  return { command, args, env };
}

/** One entry in the `mcpServers` shape most tools share. `urlMeans` is what a
 * bare `url` means in that tool: Gemini CLI and Qwen Code treat it as SSE and
 * use `httpUrl` for streamable HTTP; the others mean streamable HTTP. */
function fromMcpServersEntry(raw: unknown, urlMeans: "http" | "sse"): { spec: McpServerSpec; notes: ImportNote[] } | null {
  const entry = record(raw);
  if (!entry) return null;
  const notes: ImportNote[] = [];
  if (entry.disabled === true || entry.enabled === false) notes.push({ code: "disabledInSource" });
  const url = [entry.httpUrl, entry.serverUrl, entry.url].find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  if (url) {
    const declared = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
    const type = declared === "sse" ? "sse"
      : declared === "http" || declared === "streamable-http" || declared === "streamablehttp" ? "http"
      : typeof entry.httpUrl === "string" || typeof entry.serverUrl === "string" ? "http"
      : urlMeans;
    return { spec: remote(type, url.trim(), stringMap(entry.headers, notes)), notes };
  }
  if (typeof entry.command === "string" && entry.command.trim()) {
    return { spec: stdio(entry.command.trim(), strings(entry.args), stringMap(entry.env, notes)), notes };
  }
  return null;
}

function mcpServersMap(value: unknown, urlMeans: "http" | "sse", source: FoundServer["source"]): FoundServer[] {
  const found: FoundServer[] = [];
  for (const [name, raw] of Object.entries(record(value) ?? {})) {
    const parsed = fromMcpServersEntry(raw, urlMeans);
    if (parsed) found.push({ name, ...parsed, source });
  }
  return found;
}

function parseClaudeCode(text: string, file: SourceFile): FoundServer[] {
  const root = record(JSON.parse(text)) ?? {};
  const source = { id: file.id, label: file.label };
  const found = mcpServersMap(root.mcpServers, "http", source);
  for (const [project, value] of Object.entries(record(root.projects) ?? {})) {
    found.push(...mcpServersMap(record(value)?.mcpServers, "http", { ...source, detail: project }));
  }
  return found;
}

function parseCodex(text: string, file: SourceFile): FoundServer[] {
  const root = parseTomlLite(text);
  const found: FoundServer[] = [];
  for (const [name, raw] of Object.entries(record(root.mcp_servers) ?? {})) {
    const entry = record(raw);
    if (!entry) continue;
    const notes: ImportNote[] = [];
    if (entry.enabled === false) notes.push({ code: "disabledInSource" });
    // names of variables codex reads from its own environment at run time:
    // their values are not in the file and are not copied from this process
    const fromEnvironment = [
      ...strings(entry.env_vars),
      ...Object.keys(record(entry.env_http_headers) ?? {}),
      ...(typeof entry.bearer_token_env_var === "string" ? ["Authorization"] : []),
    ];
    if (fromEnvironment.length) notes.push({ code: "envFromEnvironment", keys: fromEnvironment });
    let spec: McpServerSpec | null = null;
    if (typeof entry.url === "string" && entry.url.trim()) spec = remote("http", entry.url.trim(), stringMap(entry.http_headers, notes));
    else if (typeof entry.command === "string" && entry.command.trim()) spec = stdio(entry.command.trim(), strings(entry.args), stringMap(entry.env, notes));
    if (spec) found.push({ name, spec, notes, source: { id: file.id, label: file.label } });
  }
  return found;
}

function parseOpenCode(text: string, file: SourceFile): FoundServer[] {
  const root = record(JSON.parse(text)) ?? {};
  const found: FoundServer[] = [];
  for (const [name, raw] of Object.entries(record(root.mcp) ?? {})) {
    const entry = record(raw);
    if (!entry) continue;
    const notes: ImportNote[] = [];
    if (entry.enabled === false) notes.push({ code: "disabledInSource" });
    let spec: McpServerSpec | null = null;
    if (typeof entry.url === "string" && entry.url.trim()) {
      spec = remote("http", entry.url.trim(), stringMap(entry.headers, notes));
    } else {
      const command = strings(entry.command);
      if (command[0]?.trim()) spec = stdio(command[0].trim(), command.slice(1), stringMap(entry.environment, notes));
    }
    if (spec) found.push({ name, spec, notes, source: { id: file.id, label: file.label } });
  }
  return found;
}

/** The `mcp_servers` block of a parsed Hermes config.yaml, for the Hermes
 * profile import: the same parsing the MCP import uses. */
export function hermesMcpServers(config: unknown): Array<{ name: string; spec: McpServerSpec; notes: ImportNote[] }> {
  return mcpServersMap(record(config)?.mcp_servers, "http", { id: "hermes", label: "Hermes" })
    .map(({ name, spec, notes }) => ({ name, spec, notes }));
}

function parseHermes(text: string, file: SourceFile): FoundServer[] {
  const root = record(parseYaml(text)) ?? {};
  return mcpServersMap(root.mcp_servers, "http", { id: file.id, label: file.label });
}

function parseVsCode(text: string, file: SourceFile): FoundServer[] {
  // VS Code's mcp.json allows comments and trailing commas (JSONC)
  const withoutComments = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, quoted) => quoted ?? "");
  const root = record(JSON.parse(withoutComments.replace(/,(\s*[}\]])/g, "$1"))) ?? {};
  return mcpServersMap(root.servers ?? record(root.mcp)?.servers, "http", { id: file.id, label: file.label });
}

function parseSource(file: SourceFile, text: string): FoundServer[] {
  const source = { id: file.id, label: file.label };
  switch (file.format) {
    case "claude-code": return parseClaudeCode(text, file);
    case "mcp-servers": return mcpServersMap(record(JSON.parse(text))?.mcpServers, "http", source);
    case "gemini": return mcpServersMap(record(JSON.parse(text))?.mcpServers, "sse", source);
    case "codex": return parseCodex(text, file);
    case "opencode": return parseOpenCode(text, file);
    case "hermes": return parseHermes(text, file);
    case "vscode": return parseVsCode(text, file);
  }
}

const NPX_RUNNERS = new Set(["npx", "npx.cmd", "bunx", "pnpx"]);

function normalizeUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
  } catch {
    return value.trim();
  }
}

/** The transport target two definitions share when they are the same
 * server: the URL (including a URL reached through `npx mcp-remote`, at any
 * version), or the command and its arguments. */
export function mcpTargetKey(spec: McpServerSpec): string {
  if (isRemoteMcpServer(spec)) return `url:${normalizeUrl(spec.url)}`;
  const runner = basename(spec.command).toLowerCase();
  const args = NPX_RUNNERS.has(runner) ? spec.args.filter((arg) => arg !== "-y" && arg !== "--yes") : spec.args;
  if (NPX_RUNNERS.has(runner) && /^mcp-remote(@[^\s]+)?$/.test(args[0] ?? "") && /^https?:\/\//i.test(args[1] ?? "")) {
    return `url:${normalizeUrl(args[1]!)}`;
  }
  return `cmd:${JSON.stringify([spec.command, ...args])}`;
}

function idFor(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** Read every source this machine has. Missing files are normal; a file
 * that exists but cannot be parsed is reported as unreadable. */
export function scanMcpSources(options: {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  readFile?: (path: string) => string;
} = {}): { servers: ScannedServer[]; sources: SourceStatus[] } {
  const read = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  const sources: SourceStatus[] = [];
  const byTarget = new Map<string, ScannedServer>();
  for (const file of mcpSourceFiles(options.home, options.env, options.platform)) {
    let text: string;
    try {
      text = read(file.path);
    } catch {
      sources.push({ id: file.id, label: file.label, path: file.path, state: "missing", servers: 0 });
      continue;
    }
    let found: FoundServer[];
    try {
      found = parseSource(file, text);
    } catch {
      sources.push({ id: file.id, label: file.label, path: file.path, state: "unreadable", servers: 0 });
      continue;
    }
    sources.push({ id: file.id, label: file.label, path: file.path, state: "found", servers: found.length });
    for (const server of found) {
      const key = mcpTargetKey(server.spec);
      const existing = byTarget.get(key);
      if (!existing) {
        byTarget.set(key, { id: idFor(key), name: server.name, spec: server.spec, notes: server.notes, sources: [server.source] });
        continue;
      }
      if (!existing.sources.some((source) => source.id === server.source.id && source.detail === server.source.detail)) {
        existing.sources.push(server.source);
      }
      // Prefer a definition that runs the sign-in bridge (mcp-remote) over a
      // bare URL for the same server: it is the one every engine can use.
      if (isRemoteMcpServer(existing.spec) && !isRemoteMcpServer(server.spec)) {
        existing.spec = server.spec;
        existing.notes = server.notes;
      }
    }
  }
  return { servers: [...byTarget.values()], sources };
}

const SECRET_NAME = /(key|token|secret|passw|pwd|auth|cred|bearer|cookie|session|private|signature|\bpat\b)/i;
const SECRET_PREFIX = /^(sk-|sk_|pk_|rk_|ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|xox[abpr]-|eyJ|AKIA|ASIA|AIza|ya29\.|Bearer\s|Basic\s|npm_|hf_)/i;

/** Values that look like credentials: known token shapes, or a long run of
 * token characters mixing letters and digits. */
export function looksSecret(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (SECRET_PREFIX.test(text)) return true;
  return text.length >= 20 && /^[A-Za-z0-9_\-+/=.~]+$/.test(text) && /[0-9]/.test(text) && /[A-Za-z]/.test(text) && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(text);
}

const MASK = "••••";

function maskUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return looksSecret(value) ? MASK : value;
  }
  if (url.username) url.username = MASK;
  if (url.password) url.password = MASK;
  // a snapshot: set() below replaces values while this loop runs
  for (const [name, item] of Array.from(url.searchParams)) {
    if (SECRET_NAME.test(name) || looksSecret(item)) url.searchParams.set(name, MASK);
  }
  url.pathname = url.pathname.split("/").map((segment) => (looksSecret(decodeURIComponent(segment)) ? MASK : segment)).join("/");
  return url.toString().replaceAll(encodeURIComponent(MASK), MASK);
}

/** Mask credential-like arguments: token-shaped values, the value after a
 * secret-named flag (`--api-key xyz`, `--token=xyz`), header lines passed to
 * a bridge (`--header "Authorization: Bearer …"`), and credentials in URLs. */
export function maskArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  let maskNext = false;
  for (const arg of args) {
    if (maskNext) {
      out.push(/^[^:\s]+:\s*/.test(arg) ? arg.replace(/^([^:\s]+:\s*).*$/, `$1${MASK}`) : MASK);
      maskNext = false;
      continue;
    }
    const flag = /^(--?[A-Za-z0-9_-]+)(=(.*))?$/.exec(arg);
    if (flag) {
      const [, name, assigned, inline] = flag;
      const secretFlag = SECRET_NAME.test(name!) || /^--?(header|H)$/i.test(name!);
      if (assigned !== undefined) out.push(secretFlag || looksSecret(inline ?? "") ? `${name}=${MASK}` : arg);
      else {
        out.push(arg);
        maskNext = secretFlag;
      }
      continue;
    }
    const pair = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(arg);
    if (pair && (SECRET_NAME.test(pair[1]!) || looksSecret(pair[2]!))) {
      out.push(`${pair[1]}=${MASK}`);
      continue;
    }
    if (/^https?:\/\//i.test(arg)) out.push(maskUrl(arg));
    else if (/^[^:\s]+:\s*\S/.test(arg) && SECRET_NAME.test(arg.split(":")[0]!)) out.push(arg.replace(/^([^:\s]+:\s*).*$/, `$1${MASK}`));
    else out.push(looksSecret(arg) ? MASK : arg);
  }
  return out;
}

/** A server's command line or URL with credentials masked, for display. */
export function maskedMcpTarget(spec: McpServerSpec): string {
  return isRemoteMcpServer(spec) ? maskUrl(spec.url) : [spec.command, ...maskArgs(spec.args)].join(" ");
}

/** The renderer's view of a scan: never an env or header value, and the
 * target masked. `configured` is Atomic's own mcpServers block. */
export function publicDetected(servers: readonly ScannedServer[], configured: Record<string, unknown> | undefined): DetectedMcpServer[] {
  const configuredTargets = new Map<string, string>();
  for (const [name, raw] of Object.entries(configured ?? {})) {
    const parsed = parseStoredMcpServer(name, raw);
    if (parsed.ok) configuredTargets.set(mcpTargetKey(parsed.server), name);
  }
  return servers.map((server) => {
    const spec = server.spec;
    const remoteSpec = isRemoteMcpServer(spec);
    const alreadyAdded = configuredTargets.get(mcpTargetKey(spec));
    return {
      id: server.id,
      name: server.name,
      transport: remoteSpec ? spec.type : "stdio",
      target: remoteSpec ? maskUrl(spec.url) : [spec.command, ...maskArgs(spec.args)].join(" "),
      envKeys: remoteSpec ? [] : Object.keys(spec.env).sort(),
      headerKeys: remoteSpec ? Object.keys(spec.headers).sort() : [],
      sources: server.sources,
      ...(alreadyAdded ? { alreadyAdded } : {}),
      notes: server.notes,
    };
  });
}

/** Turn the selected scanned servers into registry entries under names that
 * are free, valid and not reserved. Each goes through the same rules as the
 * form and lands switched off. All-or-nothing: the first entry the registry
 * refuses stops the import and names itself. */
export function importScannedServers(
  selected: readonly ScannedServer[],
  configured: Record<string, unknown> | undefined,
): { ok: true; servers: Record<string, StoredMcpServer> } | { ok: false; error: string } {
  const taken = new Set(Object.keys(configured ?? {}));
  const servers: Record<string, StoredMcpServer> = {};
  for (const server of selected) {
    const base = slugMcpName(server.name) || "mcp-server";
    let name = mcpServerNameError(base) ? slugMcpName(`mcp-${base}`) || "mcp-server" : base;
    for (let index = 2; taken.has(name) || mcpServerNameError(name); index += 1) {
      const suffix = `-${index}`;
      name = `${base.slice(0, 32 - suffix.length)}${suffix}`;
      if (index > 99) return { ok: false, error: `Could not find a free name for "${server.name}".` };
    }
    const spec = server.spec;
    const parsed = parseMcpServerMutation(name, isRemoteMcpServer(spec)
      ? { type: spec.type, url: spec.url, headers: spec.headers }
      : { command: spec.command, args: spec.args, env: spec.env });
    if (!parsed.ok) return { ok: false, error: `"${server.name}": ${parsed.error}` };
    servers[name] = parsed.server;
    taken.add(name);
  }
  return { ok: true, servers };
}
