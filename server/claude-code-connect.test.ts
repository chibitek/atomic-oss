import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  claudeCodeConfigPath,
  claudeCodeHasEntry,
  claudeCodeMcpEntry,
  registerWithClaudeCode,
  unregisterFromClaudeCode,
} from "./claude-code-connect.ts";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "omb-claude-code-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const entry = claudeCodeMcpEntry({ port: 8799, tokenFile: "/data/assistants/asst_1.token", execPath: "/Applications/Atomic.app/Contents/MacOS/Atomic", entry: "/Applications/Atomic.app/Contents/Resources/server/mcp-server.js" });
const noCli = () => ({ home, env: {}, claudeCli: null });

describe("Claude Code MCP entry", () => {
  it("names the token file, never a token, and pins this computer's port", () => {
    expect(entry).toEqual({
      type: "stdio",
      command: "/Applications/Atomic.app/Contents/MacOS/Atomic",
      args: ["/Applications/Atomic.app/Contents/Resources/server/mcp-server.js"],
      env: { ELECTRON_RUN_AS_NODE: "1", OMB_PORT: "8799", ATOMIC_ASSISTANT_TOKEN_FILE: "/data/assistants/asst_1.token" },
    });
    expect(JSON.stringify(entry)).not.toMatch(/omb_asst_/);
    expect(claudeCodeMcpEntry({ port: 1, tokenFile: "t", execPath: "node", entry: "/repo/scripts/mcp-server.ts" }).args)
      .toEqual(["--experimental-strip-types", "/repo/scripts/mcp-server.ts"]);
  });

  it("follows CLAUDE_CONFIG_DIR like Claude Code does", () => {
    expect(claudeCodeConfigPath({}, home)).toBe(join(home, ".claude.json"));
    expect(claudeCodeConfigPath({ CLAUDE_CONFIG_DIR: "/cfg" }, home)).toBe(join("/cfg", ".claude.json"));
  });
});

describe("without the claude CLI", () => {
  it("merges into ~/.claude.json, keeps everything else, backs it up, keeps its mode", async () => {
    const file = join(home, ".claude.json");
    writeFileSync(file, JSON.stringify({ numStartups: 7, projects: { "/x": {} }, mcpServers: { mochii: { type: "http", url: "https://m" } } }));
    chmodSync(file, 0o600);
    const result = await registerWithClaudeCode(entry, noCli());
    expect(result).toEqual({ method: "file", configPath: file });
    const written = JSON.parse(readFileSync(file, "utf8"));
    expect(written.numStartups).toBe(7);
    expect(written.projects).toEqual({ "/x": {} });
    expect(written.mcpServers.mochii).toEqual({ type: "http", url: "https://m" });
    expect(written.mcpServers.atomic).toEqual(entry);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(`${file}.atomic-backup`, "utf8")).mcpServers.atomic).toBeUndefined();
    expect(claudeCodeHasEntry({ home, env: {} })).toBe(true);

    await unregisterFromClaudeCode(noCli());
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.mcpServers).toEqual({ mochii: { type: "http", url: "https://m" } });
    expect(claudeCodeHasEntry({ home, env: {} })).toBe(false);
  });

  it("creates the file owner-only when Claude Code has none yet", async () => {
    await registerWithClaudeCode(entry, noCli());
    const file = join(home, ".claude.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.atomic-backup`)).toBe(false);
  });

  it("refuses to overwrite a file it cannot parse", async () => {
    writeFileSync(join(home, ".claude.json"), "{ not json");
    await expect(registerWithClaudeCode(entry, noCli())).rejects.toThrow();
    expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe("{ not json");
  });
});

describe("with the claude CLI", () => {
  it("replaces the entry through `claude mcp` at user scope", async () => {
    const log = join(home, "calls.jsonl");
    const cli = join(home, "claude");
    writeFileSync(cli, `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
    chmodSync(cli, 0o755);
    const result = await registerWithClaudeCode(entry, { home, env: {}, claudeCli: cli });
    expect(result.method).toBe("cli");
    await unregisterFromClaudeCode({ home, env: {}, claudeCli: cli });
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls).toEqual([
      ["mcp", "remove", "atomic", "--scope", "user"],
      ["mcp", "add-json", "atomic", JSON.stringify(entry), "--scope", "user"],
      ["mcp", "remove", "atomic", "--scope", "user"],
    ]);
    // the CLI owns the file; Atomic never touched it
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
  });

  it("OMB_CLAUDE_CODE_CLI=off always uses the file", async () => {
    const result = await registerWithClaudeCode(entry, { home, env: { OMB_CLAUDE_CODE_CLI: "off" } });
    expect(result.method).toBe("file");
  });
});
