import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { editorHasEntry, editorTarget, editorTargets, registerWithEditor, unregisterFromEditor, withCodexEntry } from "./editor-connect.ts";

const entry = { type: "stdio" as const, command: "/Applications/Atomic.app/helper", args: ["/Applications/Atomic.app/mcp-server.js"], env: { ELECTRON_RUN_AS_NODE: "1", OMB_PORT: "8799", ATOMIC_ASSISTANT_TOKEN_FILE: "/data/assistants/asst_1.token" } };
const home = () => mkdtempSync(join(tmpdir(), "editor-home-"));
const targets = (h: string) => editorTargets(h, "darwin", {});
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("editor connections", () => {
  it("writes each editor's own format and never the token itself", () => {
    const h = home();
    for (const target of targets(h)) registerWithEditor(target, entry);
    expect(read(editorTarget("vscode", targets(h))!.configPath).servers.atomic).toEqual(entry);
    expect(read(editorTarget("cursor", targets(h))!.configPath).mcpServers.atomic).toEqual({ command: entry.command, args: entry.args, env: entry.env });
    expect(read(editorTarget("windsurf", targets(h))!.configPath).mcpServers.atomic.command).toBe(entry.command);
    expect(read(editorTarget("antigravity", targets(h))!.configPath).mcpServers.atomic.env.ATOMIC_ASSISTANT_TOKEN_FILE).toBe("/data/assistants/asst_1.token");
    expect(editorTarget("antigravity-ide", targets(h))!.configPath).toBe(join(h, ".gemini", "antigravity-ide", "mcp_config.json"));
    expect(read(editorTarget("antigravity-ide", targets(h))!.configPath).mcpServers.atomic.command).toBe(entry.command);
    expect(editorTarget("xcode", targets(h))!.configPath).toBe(join(h, "Library", "Developer", "Xcode", "CodingAssistant", "mcp-servers.json"));
    expect(read(editorTarget("xcode", targets(h))!.configPath).mcpServers.atomic).toEqual({ command: entry.command, args: entry.args, env: entry.env });
    expect(read(editorTarget("opencode", targets(h))!.configPath).mcp.atomic).toEqual({ type: "local", command: [entry.command, ...entry.args], environment: entry.env, enabled: true });
    for (const target of targets(h)) expect(readFileSync(target.configPath, "utf8")).not.toMatch(/omb_asst_/);
  });

  it("keeps every other server and setting, backs the file up, and removes only its own entry", () => {
    const h = home();
    const cursor = editorTarget("cursor", targets(h))!;
    mkdirSync(dirname(cursor.configPath), { recursive: true });
    writeFileSync(cursor.configPath, JSON.stringify({ theme: "dark", mcpServers: { neon: { url: "https://mcp.neon.tech/mcp" } } }));
    registerWithEditor(cursor, entry);
    expect(read(cursor.configPath)).toMatchObject({ theme: "dark", mcpServers: { neon: { url: "https://mcp.neon.tech/mcp" }, atomic: { command: entry.command } } });
    expect(readdirSync(dirname(cursor.configPath)).some((name) => name.startsWith("mcp.json.bak-"))).toBe(true);
    expect(editorHasEntry(cursor)).toBe(true);
    unregisterFromEditor(cursor);
    expect(read(cursor.configPath)).toEqual({ theme: "dark", mcpServers: { neon: { url: "https://mcp.neon.tech/mcp" } } });
    expect(editorHasEntry(cursor)).toBe(false);
  });

  it("refuses to overwrite a file that is not a JSON object, and ignores a missing file on removal", () => {
    const h = home();
    const vscode = editorTarget("vscode", targets(h))!;
    mkdirSync(dirname(vscode.configPath), { recursive: true });
    writeFileSync(vscode.configPath, "[1,2]");
    expect(() => registerWithEditor(vscode, entry)).toThrow(/not a JSON object/);
    expect(readFileSync(vscode.configPath, "utf8")).toBe("[1,2]");
    const opencode = editorTarget("opencode", targets(h))!;
    unregisterFromEditor(opencode);
    expect(existsSync(opencode.configPath)).toBe(false);
  });

  it("offers Xcode only on macOS", () => {
    expect(editorTargets("/home/pat", "linux", {}).some((target) => target.id === "xcode")).toBe(false);
    expect(editorTargets("/Users/pat", "darwin", {}).some((target) => target.id === "xcode")).toBe(true);
  });

  it("adds Atomic to Codex's TOML config and keeps everything else", () => {
    const h = home();
    const codex = editorTarget("codex", targets(h))!;
    expect(codex.configPath).toBe(join(h, ".codex", "config.toml"));
    expect(editorTarget("codex", editorTargets(h, "linux", { CODEX_HOME: join(h, "ch") }))!.configPath).toBe(join(h, "ch", "config.toml"));
    mkdirSync(dirname(codex.configPath), { recursive: true });
    const before = 'model = "gpt-5.5"\n\n[mcp_servers.neon]\nurl = "https://mcp.neon.tech/mcp"\n\n[profiles.fast]\nmodel = "gpt-5.5-mini"\n';
    writeFileSync(codex.configPath, before);
    registerWithEditor(codex, entry);
    const written = readFileSync(codex.configPath, "utf8");
    expect(written.startsWith(before.trimEnd())).toBe(true);
    expect(written).toContain(`[mcp_servers.atomic]\ncommand = "${entry.command}"\nargs = ["${entry.args[0]}"]\n\n[mcp_servers.atomic.env]\n"ELECTRON_RUN_AS_NODE" = "1"`);
    expect(written).not.toMatch(/omb_asst_/);
    expect(readdirSync(dirname(codex.configPath)).some((name) => name.startsWith("config.toml.bak-"))).toBe(true);
    expect(editorHasEntry(codex)).toBe(true);
    // Connecting again replaces Atomic's tables rather than adding a second copy.
    registerWithEditor(codex, { ...entry, args: ["/new/mcp-server.js"] });
    expect(readFileSync(codex.configPath, "utf8").match(/\[mcp_servers\.atomic\]/g)).toHaveLength(1);
    expect(readFileSync(codex.configPath, "utf8")).toContain('args = ["/new/mcp-server.js"]');
    unregisterFromEditor(codex);
    expect(readFileSync(codex.configPath, "utf8")).toBe(before);
    expect(editorHasEntry(codex)).toBe(false);
  });

  it("escapes Windows paths and quotes as TOML strings", () => {
    const toml = withCodexEntry("", { ...entry, command: "C:\\Program Files\\Atomic\\Atomic.exe", env: { NOTE: 'say "hi"' } });
    expect(toml).toContain('command = "C:\\\\Program Files\\\\Atomic\\\\Atomic.exe"');
    expect(toml).toContain('"NOTE" = "say \\"hi\\""');
  });
});
