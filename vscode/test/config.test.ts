import { describe, expect, it } from "vitest";

import { editorTargets } from "../../server/editor-connect.ts";
import { childEnv, discover, hostFromAppName, hostTarget, parseJsonc, type HostId } from "../src/config";

const HOME = "/Users/pat";
const files = (entries: Record<string, string>) => ({
  exists: (path: string) => path in entries,
  read: (path: string) => {
    if (!(path in entries)) throw new Error(`ENOENT ${path}`);
    return entries[path]!;
  },
});
const entry = { command: "/Applications/Atomic.app/Contents/MacOS/Atomic", args: ["/app/mcp-server.js"], env: { ELECTRON_RUN_AS_NODE: "1", OMB_PORT: "8799", ATOMIC_ASSISTANT_TOKEN_FILE: "/Users/pat/.atomic/vscode.token" } };

describe("host detection", () => {
  it.each([
    ["Visual Studio Code", "vscode"],
    ["Visual Studio Code - Insiders", "vscode"],
    ["Cursor", "cursor"],
    ["Windsurf", "windsurf"],
    ["Antigravity", "antigravity"],
    ["Antigravity IDE", "antigravity-ide"],
  ])("%s -> %s", (appName, id) => {
    expect(hostFromAppName(appName)).toBe(id);
  });

  it.each(["vscode", "cursor", "windsurf", "antigravity", "antigravity-ide"] as HostId[])("uses the config path Atomic writes for %s", (id) => {
    for (const platform of ["darwin", "linux", "win32"] as NodeJS.Platform[]) {
      const env = platform === "win32" ? { APPDATA: "C:\\Users\\pat\\AppData\\Roaming" } : {};
      const atomicSide = editorTargets(HOME, platform, env).find((target) => target.id === id)!;
      expect(hostTarget(id, HOME, platform, env).configPath).toBe(atomicSide.configPath);
    }
  });

  it("VS Code on macOS reads servers from Application Support/Code/User/mcp.json", () => {
    expect(hostTarget("vscode", HOME, "darwin", {})).toMatchObject({ configPath: "/Users/pat/Library/Application Support/Code/User/mcp.json", serversKey: "servers" });
  });
});

describe("config discovery", () => {
  it("finds VS Code's servers.atomic entry, including JSONC comments and trailing commas", () => {
    const host = hostTarget("vscode", HOME, "darwin", {});
    const fs = files({
      [host.configPath]: `{\n  // mine\n  "servers": {\n    "other": { "command": "x" },\n    "atomic": ${JSON.stringify({ type: "stdio", ...entry })},\n  },\n}`,
      [entry.env.ATOMIC_ASSISTANT_TOKEN_FILE]: "",
    });
    const found = discover(host, fs.exists, fs.read);
    expect(found).toMatchObject({ kind: "ready", entry, tokenFile: entry.env.ATOMIC_ASSISTANT_TOKEN_FILE, port: "8799" });
  });

  it.each(["cursor", "windsurf", "antigravity", "antigravity-ide"] as HostId[])("finds %s's mcpServers.atomic entry", (id) => {
    const host = hostTarget(id, HOME, "darwin", {});
    const fs = files({ [host.configPath]: JSON.stringify({ mcpServers: { atomic: entry } }), [entry.env.ATOMIC_ASSISTANT_TOKEN_FILE]: "" });
    expect(discover(host, fs.exists, fs.read)).toMatchObject({ kind: "ready", entry });
  });

  it("asks to connect when there is no config, no entry, or no token file", () => {
    const host = hostTarget("cursor", HOME, "darwin", {});
    expect(discover(host, files({}).exists, files({}).read)).toMatchObject({ kind: "missing", reason: expect.stringMatching(/Settings > Connected assistants > Code editors/) });
    const noEntry = files({ [host.configPath]: JSON.stringify({ mcpServers: { other: { command: "x" } } }) });
    expect(discover(host, noEntry.exists, noEntry.read)).toMatchObject({ kind: "missing" });
    const revoked = files({ [host.configPath]: JSON.stringify({ mcpServers: { atomic: entry } }) });
    expect(discover(host, revoked.exists, revoked.read)).toMatchObject({ kind: "missing", reason: expect.stringMatching(/disconnected in Atomic/) });
  });

  it("does not look at the other editors' keys", () => {
    const host = hostTarget("vscode", HOME, "darwin", {});
    const fs = files({ [host.configPath]: JSON.stringify({ mcpServers: { atomic: entry } }), [entry.env.ATOMIC_ASSISTANT_TOKEN_FILE]: "" });
    expect(discover(host, fs.exists, fs.read).kind).toBe("missing");
  });

  it("reports an unreadable config instead of throwing", () => {
    const host = hostTarget("cursor", HOME, "darwin", {});
    const fs = files({ [host.configPath]: "{ not json" });
    expect(discover(host, fs.exists, fs.read)).toMatchObject({ kind: "missing", reason: expect.stringMatching(/Could not read/) });
  });

  it("keeps comment markers inside strings", () => {
    expect(parseJsonc(`{"url": "http://x//y", "a": "/* no */"}`)).toEqual({ url: "http://x//y", a: "/* no */" });
  });

  it("starts the server with only the entry's env plus PATH and HOME", () => {
    const env = childEnv(entry, { PATH: "/bin", HOME, SECRET_THING: "nope", OPENMAUSBOT_TOKEN: "nope" });
    expect(env).toEqual({ PATH: "/bin", HOME, ...entry.env });
  });
});
