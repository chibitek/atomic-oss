// Finds the "atomic" MCP server entry that Atomic's Settings > Connected
// assistants > Code editors wrote for this editor. Paths and keys mirror
// server/editor-connect.ts; test/config.test.ts keeps the two in step.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type HostId = "vscode" | "cursor" | "windsurf" | "antigravity" | "antigravity-ide";

export interface HostTarget {
  id: HostId;
  label: string;
  configPath: string;
  serversKey: "servers" | "mcpServers";
}

export interface AtomicEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type Discovery =
  | { kind: "ready"; host: HostTarget; entry: AtomicEntry; tokenFile: string; port: string }
  | { kind: "missing"; host: HostTarget; reason: string };

export const SERVER_NAME = "atomic";

export function hostFromAppName(appName: string): HostId {
  const name = appName.toLowerCase();
  if (name.includes("cursor")) return "cursor";
  if (name.includes("windsurf")) return "windsurf";
  if (name.includes("antigravity ide")) return "antigravity-ide";
  if (name.includes("antigravity")) return "antigravity";
  return "vscode";
}

export function hostTarget(id: HostId, home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): HostTarget {
  const appData = platform === "win32"
    ? env.APPDATA || join(home, "AppData", "Roaming")
    : platform === "darwin" ? join(home, "Library", "Application Support") : env.XDG_CONFIG_HOME || join(home, ".config");
  switch (id) {
    case "cursor":
      return { id, label: "Cursor", configPath: join(home, ".cursor", "mcp.json"), serversKey: "mcpServers" };
    case "windsurf":
      return { id, label: "Windsurf", configPath: join(home, ".codeium", "windsurf", "mcp_config.json"), serversKey: "mcpServers" };
    case "antigravity":
      return { id, label: "Antigravity", configPath: join(home, ".gemini", "antigravity", "mcp_config.json"), serversKey: "mcpServers" };
    case "antigravity-ide":
      return { id, label: "Antigravity IDE", configPath: join(home, ".gemini", "antigravity-ide", "mcp_config.json"), serversKey: "mcpServers" };
    case "vscode":
      return { id, label: "VS Code", configPath: join(appData, "Code", "User", "mcp.json"), serversKey: "servers" };
  }
}

/** JSON with // and block comments and trailing commas, as VS Code allows in mcp.json. */
export function parseJsonc(raw: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") out += raw[++i] ?? "";
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
    } else if (ch === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && raw[i + 1] === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  try {
    return JSON.parse(out);
  } catch {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const NOT_CONNECTED = "Connect this editor in Atomic: Settings > Connected assistants > Code editors";

export function discover(host: HostTarget, fileExists: (path: string) => boolean = existsSync, readFile: (path: string) => string = (path) => readFileSync(path, "utf8")): Discovery {
  if (!fileExists(host.configPath)) return { kind: "missing", host, reason: NOT_CONNECTED };
  let config: Record<string, unknown> | undefined;
  try {
    const raw = readFile(host.configPath);
    config = record(raw.trim() ? parseJsonc(raw) : {});
  } catch (error) {
    return { kind: "missing", host, reason: `Could not read ${host.configPath}: ${(error as Error).message}` };
  }
  const server = record(record(config?.[host.serversKey])?.[SERVER_NAME]);
  if (!server || typeof server.command !== "string") return { kind: "missing", host, reason: NOT_CONNECTED };
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(record(server.env) ?? {})) {
    if (typeof value === "string") env[key] = value;
  }
  const tokenFile = env.ATOMIC_ASSISTANT_TOKEN_FILE;
  if (!tokenFile) return { kind: "missing", host, reason: NOT_CONNECTED };
  if (!fileExists(tokenFile)) return { kind: "missing", host, reason: `${host.label} was disconnected in Atomic. ${NOT_CONNECTED}` };
  const args = Array.isArray(server.args) ? server.args.filter((arg): arg is string => typeof arg === "string") : [];
  return { kind: "ready", host, entry: { command: server.command, args, env }, tokenFile, port: env.OMB_PORT ?? "8799" };
}

/** Only what the server needs from this process, plus the entry's own env. */
export function childEnv(entry: AtomicEntry, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TMPDIR", "TEMP", "TMP"]) {
    const value = parent[key];
    if (value) env[key] = value;
  }
  return { ...env, ...entry.env };
}
