// Adds (and removes) Atomic as an MCP server in Claude Code's user config, so
// Claude Code on this Mac can work with the team as a connected assistant.
//
// The entry names the token FILE (ATOMIC_ASSISTANT_TOKEN_FILE), never the
// token, so neither ~/.claude.json nor a chat transcript ever holds it.
//
// Claude Code rewrites ~/.claude.json itself while it runs, so the preferred
// route is its own CLI (`claude mcp add-json --scope user`), which edits the
// file the way Claude Code expects. Without the CLI, the entry is merged in
// directly: the file is copied to a backup first, then replaced atomically
// with its permissions kept.
import { execFile, type ExecFileOptions } from "node:child_process";
import { resolveCli } from "./procs.ts";
import { spawnOptionsFor } from "./spawn-command.ts";
import { copyFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { writeFileAtomic } from "./atomic.ts";
import { augmentedPath, findCliCandidates } from "./env-path.ts";
import { resolveAssistantMcpEntry } from "./proxy-paths.ts";

const execFileAsync = promisify(execFile);
/** `claude` is claude.cmd on a Windows npm install: resolve it first. */
const run = (cli: string, args: string[], options: ExecFileOptions) => {
  const resolved = resolveCli(cli, args, options.env);
  return execFileAsync(resolved.command, resolved.args, spawnOptionsFor(resolved, options));
};
export const CLAUDE_CODE_SERVER_NAME = "atomic";

export interface McpStdioEntry {
  type: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** How Claude Code starts Atomic's MCP server: this runtime (Electron as
 * Node when packaged, Node in a checkout) on the bundled or source entry. */
export function claudeCodeMcpEntry(input: { port: number; tokenFile: string; execPath?: string; entry?: string }): McpStdioEntry {
  const entry = input.entry ?? resolveAssistantMcpEntry();
  return {
    type: "stdio",
    command: input.execPath ?? process.execPath,
    args: entry.endsWith(".ts") ? ["--experimental-strip-types", entry] : [entry],
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      OMB_PORT: String(input.port),
      ATOMIC_ASSISTANT_TOKEN_FILE: input.tokenFile,
    },
  };
}

/** Claude Code's user config: $CLAUDE_CONFIG_DIR/.claude.json when set, else ~/.claude.json. */
export function claudeCodeConfigPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, ".claude.json") : join(home, ".claude.json");
}

export type ConnectMethod = "cli" | "file";

export interface ClaudeCodeOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Absent: looked up on the augmented PATH. null: never use the CLI. */
  claudeCli?: string | null;
}

/** OMB_CLAUDE_CODE_CLI pins the CLI (a path) or turns it off ("off"): the
 * test fixture turns it off so no real Claude Code ever runs from a test. */
function cliFor(options: ClaudeCodeOptions): string | undefined {
  if (options.claudeCli === null) return undefined;
  if (options.claudeCli) return options.claudeCli;
  const pinned = (options.env ?? process.env).OMB_CLAUDE_CODE_CLI?.trim();
  if (pinned === "off") return undefined;
  return pinned || findCliCandidates("claude")[0];
}

function cliEnv(options: ClaudeCodeOptions): NodeJS.ProcessEnv {
  return { ...(options.env ?? process.env), PATH: augmentedPath() };
}

export async function registerWithClaudeCode(entry: McpStdioEntry, options: ClaudeCodeOptions = {}): Promise<{ method: ConnectMethod; configPath: string }> {
  const configPath = claudeCodeConfigPath(options.env, options.home);
  const cli = cliFor(options);
  if (cli) {
    // add-json refuses a name that exists; replacing is the point of reconnecting.
    await run(cli, ["mcp", "remove", CLAUDE_CODE_SERVER_NAME, "--scope", "user"], { env: cliEnv(options), timeout: 30_000 }).catch(() => undefined);
    await run(cli, ["mcp", "add-json", CLAUDE_CODE_SERVER_NAME, JSON.stringify(entry), "--scope", "user"], { env: cliEnv(options), timeout: 30_000 });
    return { method: "cli", configPath };
  }
  editConfig(configPath, (servers) => ({ ...servers, [CLAUDE_CODE_SERVER_NAME]: entry }));
  return { method: "file", configPath };
}

export async function unregisterFromClaudeCode(options: ClaudeCodeOptions = {}): Promise<void> {
  const cli = cliFor(options);
  if (cli) {
    await run(cli, ["mcp", "remove", CLAUDE_CODE_SERVER_NAME, "--scope", "user"], { env: cliEnv(options), timeout: 30_000 }).catch(() => undefined);
    return;
  }
  const configPath = claudeCodeConfigPath(options.env, options.home);
  if (!existsSync(configPath)) return;
  editConfig(configPath, (servers) => {
    const { [CLAUDE_CODE_SERVER_NAME]: _removed, ...rest } = servers;
    return rest;
  });
}

/** Whether Claude Code's user config names Atomic right now. */
export function claudeCodeHasEntry(options: ClaudeCodeOptions = {}): boolean {
  try {
    const config = JSON.parse(readFileSync(claudeCodeConfigPath(options.env, options.home), "utf8"));
    return Boolean(config?.mcpServers?.[CLAUDE_CODE_SERVER_NAME]);
  } catch {
    return false;
  }
}

function editConfig(configPath: string, change: (servers: Record<string, unknown>) => Record<string, unknown>): void {
  let config: Record<string, unknown> = {};
  let mode = 0o600;
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8");
    const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${configPath} is not a JSON object; add the entry with \`claude mcp add-json\` instead`);
    config = parsed as Record<string, unknown>;
    mode = statSync(configPath).mode & 0o777;
    copyFileSync(configPath, `${configPath}.atomic-backup`);
  }
  const servers = config.mcpServers && typeof config.mcpServers === "object" && !Array.isArray(config.mcpServers)
    ? config.mcpServers as Record<string, unknown>
    : {};
  writeFileAtomic(configPath, JSON.stringify({ ...config, mcpServers: change(servers) }, null, 2) + "\n", { mode });
}
