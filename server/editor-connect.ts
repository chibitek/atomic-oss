// Adds (and removes) Atomic as an MCP server in the code editors people use
// beside it: VS Code, Cursor, Windsurf, Antigravity, OpenCode and Codex. Each gets
// its own connected-assistant token, named after the editor, so it can be
// revoked on its own; the config names the token FILE, never the token.
//
// Every write copies the existing file to a timestamped backup first and
// replaces it atomically with its permissions kept. Only the "atomic" key is
// touched; every other server in the file stays as it was.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { CLAUDE_CODE_SERVER_NAME, type McpStdioEntry } from "./claude-code-connect.ts";

export type EditorId = "vscode" | "cursor" | "windsurf" | "antigravity" | "antigravity-ide" | "xcode" | "opencode" | "codex";
type Format = "vscode" | "mcp-servers" | "opencode" | "codex-toml";

export interface EditorTarget {
  id: EditorId;
  /** Also the connected assistant's label, which is how it is revoked. */
  label: string;
  configPath: string;
  format: Format;
  /** Where the editor lives, to tell whether it is installed. */
  installedAt: string[];
}

export function editorTargets(home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): EditorTarget[] {
  const appData = platform === "win32"
    ? env.APPDATA || join(home, "AppData", "Roaming")
    : platform === "darwin" ? join(home, "Library", "Application Support") : env.XDG_CONFIG_HOME || join(home, ".config");
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, ".config");
  const apps = (name: string) => (platform === "darwin" ? [`/Applications/${name}.app`, join(home, "Applications", `${name}.app`)] : []);
  return [
    { id: "vscode", label: "VS Code", configPath: join(appData, "Code", "User", "mcp.json"), format: "vscode", installedAt: [...apps("Visual Studio Code"), join(appData, "Code")] },
    { id: "cursor", label: "Cursor", configPath: join(home, ".cursor", "mcp.json"), format: "mcp-servers", installedAt: [...apps("Cursor"), join(home, ".cursor")] },
    { id: "windsurf", label: "Windsurf", configPath: join(home, ".codeium", "windsurf", "mcp_config.json"), format: "mcp-servers", installedAt: [...apps("Windsurf"), join(home, ".codeium", "windsurf")] },
    { id: "antigravity", label: "Antigravity", configPath: join(home, ".gemini", "antigravity", "mcp_config.json"), format: "mcp-servers", installedAt: [...apps("Antigravity"), join(home, ".gemini", "antigravity")] },
    // Google's Antigravity IDE is a separate app from Antigravity and reads its own MCP config.
    { id: "antigravity-ide", label: "Antigravity IDE", configPath: join(home, ".gemini", "antigravity-ide", "mcp_config.json"), format: "mcp-servers", installedAt: [...apps("Antigravity IDE"), join(home, ".gemini", "antigravity-ide")] },
    // Xcode 26.3+ shares one MCP server list with all of its coding agents (Claude, Codex, Gemini). macOS only.
    ...(platform === "darwin" ? [{ id: "xcode" as const, label: "Xcode", configPath: join(home, "Library", "Developer", "Xcode", "CodingAssistant", "mcp-servers.json"), format: "mcp-servers" as const, installedAt: [...apps("Xcode"), join(home, "Library", "Developer", "Xcode", "CodingAssistant")] }] : []),
    { id: "opencode", label: "OpenCode", configPath: join(xdgConfig, "opencode", "opencode.json"), format: "opencode", installedAt: [join(home, ".opencode"), join(xdgConfig, "opencode")] },
    // Codex (CLI and app) reads [mcp_servers.*] from its TOML config; with it, Codex can hand work to Atomic Engine (atomic_engine).
    { id: "codex", label: "Codex", configPath: join(env.CODEX_HOME || join(home, ".codex"), "config.toml"), format: "codex-toml", installedAt: [...apps("Codex"), env.CODEX_HOME || join(home, ".codex")] },
  ];
}

export function editorTarget(id: string, targets: EditorTarget[] = editorTargets()): EditorTarget | undefined {
  return targets.find((target) => target.id === id);
}

export function editorInstalled(target: EditorTarget): boolean {
  return target.installedAt.some((path) => existsSync(path));
}

/** The editor's own shape for the same stdio server. */
export function editorEntry(format: Format, entry: McpStdioEntry): unknown {
  if (format === "vscode") return entry;
  if (format === "opencode") return { type: "local", command: [entry.command, ...entry.args], environment: entry.env, enabled: true };
  return { command: entry.command, args: entry.args, env: entry.env };
}

const serversKey = (format: Format) => (format === "vscode" ? "servers" : format === "opencode" ? "mcp" : "mcpServers");

function readConfig(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, "utf8");
  const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} is not a JSON object`);
  return parsed as Record<string, unknown>;
}

// Codex's config is TOML. Only Atomic's own tables are written or removed
// ([mcp_servers.atomic] and its sub-tables); every other line stays as it
// was. JSON string escapes are valid TOML basic strings.
const CODEX_TABLE = new RegExp(`^\\s*\\[mcp_servers\\.${CLAUDE_CODE_SERVER_NAME}(\\.[^\\]]+)?\\]\\s*$`);

export function withoutCodexEntry(toml: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of toml.split("\n")) {
    if (/^\s*\[/.test(line)) skipping = CODEX_TABLE.test(line);
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\s+$/, "");
}

export function withCodexEntry(toml: string, entry: McpStdioEntry): string {
  const table = [`[mcp_servers.${CLAUDE_CODE_SERVER_NAME}]`, `command = ${JSON.stringify(entry.command)}`, `args = ${JSON.stringify(entry.args)}`];
  const env = Object.entries(entry.env ?? {});
  if (env.length) table.push("", `[mcp_servers.${CLAUDE_CODE_SERVER_NAME}.env]`, ...env.map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`));
  const rest = withoutCodexEntry(toml);
  return `${rest ? `${rest}\n\n` : ""}${table.join("\n")}\n`;
}

const codexHasEntry = (toml: string) => toml.split("\n").some((line) => CODEX_TABLE.test(line) && !line.includes(`${CLAUDE_CODE_SERVER_NAME}.`));

function writeConfig(path: string, config: Record<string, unknown> | string, now: Date): void {
  let mode = 0o600;
  if (existsSync(path)) {
    mode = statSync(path).mode & 0o777;
    copyFileSync(path, `${path}.bak-${now.toISOString().replace(/[:.]/g, "-")}`);
  } else {
    mkdirSync(dirname(path), { recursive: true });
  }
  writeFileAtomic(path, typeof config === "string" ? config : `${JSON.stringify(config, null, 2)}\n`, { mode });
}

const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

export function registerWithEditor(target: EditorTarget, entry: McpStdioEntry, now = new Date()): void {
  if (target.format === "codex-toml") return writeConfig(target.configPath, withCodexEntry(readText(target.configPath), entry), now);
  const config = readConfig(target.configPath);
  const key = serversKey(target.format);
  const servers = (config[key] && typeof config[key] === "object" && !Array.isArray(config[key]) ? config[key] : {}) as Record<string, unknown>;
  writeConfig(target.configPath, { ...config, [key]: { ...servers, [CLAUDE_CODE_SERVER_NAME]: editorEntry(target.format, entry) } }, now);
}

export function unregisterFromEditor(target: EditorTarget, now = new Date()): void {
  if (!existsSync(target.configPath)) return;
  if (target.format === "codex-toml") {
    const toml = readText(target.configPath);
    if (codexHasEntry(toml)) writeConfig(target.configPath, `${withoutCodexEntry(toml)}\n`, now);
    return;
  }
  const config = readConfig(target.configPath);
  const key = serversKey(target.format);
  const servers = config[key] as Record<string, unknown> | undefined;
  if (!servers || typeof servers !== "object" || !(CLAUDE_CODE_SERVER_NAME in servers)) return;
  const { [CLAUDE_CODE_SERVER_NAME]: _removed, ...rest } = servers;
  writeConfig(target.configPath, { ...config, [key]: rest }, now);
}

export function editorHasEntry(target: EditorTarget): boolean {
  try {
    if (target.format === "codex-toml") return codexHasEntry(readText(target.configPath));
    const servers = readConfig(target.configPath)[serversKey(target.format)];
    return Boolean(servers && typeof servers === "object" && CLAUDE_CODE_SERVER_NAME in servers);
  } catch {
    return false;
  }
}
