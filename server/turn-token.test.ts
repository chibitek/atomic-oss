// Per-turn proxy tokens on disk: the harness rewrites one small file per bot,
// thread and kind each turn, and a proxy an engine kept from an earlier turn
// reads it per request instead of presenting the token it was spawned with.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createControlClient } from "./control-client.ts";
import { mcpSessionKey } from "./drivers/acp/session-key.ts";
import { harnessClientFromEnv } from "./drivers/agents-client.ts";
import { createPhoneClaim } from "./drivers/phone-proxy.ts";
import { gatedLocalComputer } from "./local-computer.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";
import { turnTokenReader } from "./turn-token.ts";
import {
  controlTurnToken, forgetThreadTurnTokens, sweepTurnTokenFiles, TURN_TOKEN_KINDS, turnTokenFile, writeAgentsTokenFile, writeTurnTokenFile,
} from "./turn-token-file.ts";
import { ephemeralWorkspaceTokenPath } from "./workspace-backup-policy.ts";

let dir: string;
let harness: Server;
let url: string;
/** The one token the fake harness accepts, as after a revoke of the last turn's. */
let live: string;
let seen: string[];
const children: ChildProcessWithoutNullStreams[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "turn-token-"));
  seen = [];
  harness = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push(req.headers.authorization ?? "");
      res.setHeader("content-type", "application/json");
      if (req.headers.authorization !== `Bearer ${live}`) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: "this turn's tool access has expired", code: "INTERNAL_CAPABILITY_EXPIRED" }));
      }
      const tools = [{ name: "fixture_tool" }];
      return res.end(JSON.stringify({ tools, result: { tools }, held: false, helpOpen: false, bots: [] }));
    });
  });
  await new Promise<void>((ready) => harness.listen(0, "127.0.0.1", ready));
  url = `http://127.0.0.1:${(harness.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  await new Promise((done) => harness.close(done));
  rmSync(dir, { recursive: true, force: true });
});

/** Turn 1 mints and writes; turn 2 mints, rewrites the same file, and the
 * harness stops accepting turn 1's token. */
function turns(kind: (typeof TURN_TOKEN_KINDS)[number]) {
  const file = writeTurnTokenFile(kind, "bot-1", "thread-1", "turn-1-token", "", dir);
  live = "turn-1-token";
  return {
    file,
    second: () => {
      expect(writeTurnTokenFile(kind, "bot-1", "thread-1", "turn-2-token", "", dir)).toBe(file);
      live = "turn-2-token";
    },
  };
}

function stdioProxy(path: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", path], {
    env: { PATH: process.env.PATH ?? "", OMB_HARNESS_URL: url, ...env }, stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  const replies = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as { id: number; result?: Record<string, unknown>; error?: unknown };
    replies.get(message.id)?.(message);
  });
  let next = 0;
  return (method: string) => new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => {
    const id = ++next;
    replies.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: {} })}\n`);
  });
}

describe("turn token files", () => {
  it("writes one 0600 file per bot, thread, kind and scope, stable across turns", () => {
    const first = writeTurnTokenFile("browser", "bot-1", "thread-1", "a", "", dir);
    expect(first).toBe(join(dir, "browser-tokens", `${first.split("/").at(-1)}`));
    expect(first).toMatch(/browser-tokens\/[0-9a-f]{24}\.token$/);
    expect(writeTurnTokenFile("browser", "bot-1", "thread-1", "b", "", dir)).toBe(first);
    expect(readFileSync(first, "utf8")).toBe("b");
    if (process.platform !== "win32") expect(statSync(first).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "browser-tokens"))).toEqual([first.split("/").at(-1)]);
    const others = [
      turnTokenFile("browser", "bot-2", "thread-1", "", dir), turnTokenFile("browser", "bot-1", "thread-2", "", dir),
      turnTokenFile("accounts", "bot-1", "thread-1", "", dir), turnTokenFile("browser", "bot-1", "thread-1", "vm-a", dir),
    ];
    expect(new Set([first, ...others]).size).toBe(5);
  });

  it("keeps the agents file where the agents proxy fix put it", () => {
    const path = writeAgentsTokenFile("bot-1", "thread-1", "a", dir);
    expect(path).toBe(turnTokenFile("agents", "bot-1", "thread-1", "", dir));
    expect(path.startsWith(join(dir, "agents-tokens"))).toBe(true);
  });

  it("gives each Local VM target its own computer token file", () => {
    const host = controlTurnToken("bot-scope", "thread-scope", undefined, "host-token", dir);
    const vm = controlTurnToken("bot-scope", "thread-scope", { containerName: "vm-a" }, "vm-token", dir);
    try {
      expect(host.tokenFile).not.toBe(vm.tokenFile);
      expect(readFileSync(host.tokenFile, "utf8")).toBe("host-token");
      expect(readFileSync(vm.tokenFile, "utf8")).toBe("vm-token");
      expect(controlTurnToken("bot-scope", "thread-scope", { containerName: "vm-a" }, "vm-token-2", dir).tokenFile).toBe(vm.tokenFile);
    } finally {
      forgetThreadTurnTokens("thread-scope");
    }
    expect(existsSync(host.tokenFile) || existsSync(vm.tokenFile)).toBe(false);
  });

  it("removes a deleted thread's files and leaves other threads alone", () => {
    const gone = [writeTurnTokenFile("browser", "bot-1", "thread-gone", "a", "", dir), writeTurnTokenFile("phone", "bot-1", "thread-gone", "a", "", dir)];
    const kept = writeTurnTokenFile("browser", "bot-1", "thread-kept", "a", "", dir);
    forgetThreadTurnTokens("thread-gone");
    expect(gone.map((path) => existsSync(path))).toEqual([false, false]);
    expect(existsSync(kept)).toBe(true);
    forgetThreadTurnTokens("thread-gone");
  });

  it("sweeps files left by an earlier server process, and nothing else", () => {
    for (const kind of TURN_TOKEN_KINDS) {
      mkdirSync(join(dir, `${kind}-tokens`), { recursive: true });
      writeFileSync(join(dir, `${kind}-tokens`, "0123456789abcdef01234567.token"), "stale");
    }
    writeFileSync(join(dir, "browser-tokens", "0123456789abcdef01234567.token.123.abc.tmp"), "half");
    writeFileSync(join(dir, "browser-tokens", "notes.md"), "keep");
    mkdirSync(join(dir, "hook-tokens"));
    writeFileSync(join(dir, "hook-tokens", "0123456789abcdef01234567.token"), "not ours");
    expect(sweepTurnTokenFiles(dir)).toBe(TURN_TOKEN_KINDS.length + 1);
    expect(readdirSync(join(dir, "browser-tokens"))).toEqual(["notes.md"]);
    expect(readdirSync(join(dir, "agents-tokens"))).toEqual([]);
    expect(readdirSync(join(dir, "hook-tokens"))).toHaveLength(1);
  });

  it("sweeps once, before a process's first write, never over its own live files", () => {
    mkdirSync(join(dir, "phone-tokens"), { recursive: true });
    writeFileSync(join(dir, "phone-tokens", "aaaaaaaaaaaaaaaaaaaaaaaa.token"), "stale");
    const first = writeTurnTokenFile("browser", "bot-1", "thread-1", "a", "", dir);
    expect(readdirSync(join(dir, "phone-tokens"))).toEqual([]);
    const second = writeTurnTokenFile("phone", "bot-1", "thread-1", "b", "", dir);
    expect(existsSync(first) && existsSync(second)).toBe(true);
  });

  it("never exports any kind's token directory in a workspace backup", () => {
    for (const kind of TURN_TOKEN_KINDS) {
      expect(ephemeralWorkspaceTokenPath(`${kind}-tokens`)).toBe(true);
      expect(ephemeralWorkspaceTokenPath(`${kind}-tokens/0123456789abcdef01234567.token`)).toBe(true);
      expect(ephemeralWorkspaceTokenPath(`${kind}-tokens.md`)).toBe(false);
      expect(ephemeralWorkspaceTokenPath(`workspaces/bot/${kind}-tokens/x.token`)).toBe(false);
    }
  });
});

describe("turnTokenReader", () => {
  it("reads the file per call and falls back to the spawn token", () => {
    const file = join(dir, "t.token");
    const read = turnTokenReader({ X_TOKEN: " spawn ", X_TOKEN_FILE: file }, "X_TOKEN");
    expect(read()).toBe("spawn");
    writeFileSync(file, "turn-1\n");
    expect(read()).toBe("turn-1");
    writeFileSync(file, "turn-2");
    expect(read()).toBe("turn-2");
    writeFileSync(file, "  ");
    expect(read()).toBe("spawn");
    expect(turnTokenReader({ X_TOKEN: "spawn" }, "X_TOKEN")()).toBe("spawn");
    expect(turnTokenReader({}, "X_TOKEN")()).toBe("");
  });
});

describe("a proxy kept from turn 1 is still let in on turn 2", () => {
  it("accounts proxy process", async () => {
    const turn = turns("accounts");
    const request = stdioProxy(SPAWNED_PROXIES.accounts, { OMB_ACCOUNTS_TOKEN: "turn-1-token", OMB_ACCOUNTS_TOKEN_FILE: turn.file });
    expect((await request("tools/list")).result).toEqual({ tools: [{ name: "fixture_tool" }] });
    turn.second();
    expect((await request("tools/list")).result).toEqual({ tools: [{ name: "fixture_tool" }] });
    expect(seen).toEqual(["Bearer turn-1-token", "Bearer turn-2-token"]);
  });

  it("accounts proxy process without a token file keeps presenting its spawn token", async () => {
    turns("accounts").second();
    const request = stdioProxy(SPAWNED_PROXIES.accounts, { OMB_ACCOUNTS_TOKEN: "turn-1-token" });
    expect((await request("tools/list")).error).toBeTruthy();
    expect(seen).toEqual(["Bearer turn-1-token"]);
  });

  it("browser proxy process", async () => {
    const turn = turns("browser");
    const request = stdioProxy(SPAWNED_PROXIES.browser, { OMB_BROWSER_TOKEN: "turn-1-token", OMB_BROWSER_TOKEN_FILE: turn.file });
    expect((await request("tools/list")).result).toEqual({ tools: [{ name: "fixture_tool" }] });
    turn.second();
    expect((await request("tools/list")).result).toEqual({ tools: [{ name: "fixture_tool" }] });
    expect(seen).toEqual(["Bearer turn-1-token", "Bearer turn-2-token"]);
  });

  it("phone claim", async () => {
    const turn = turns("phone");
    const claim = createPhoneClaim({ OMB_HARNESS_URL: url, OMB_PHONE_TOKEN: "turn-1-token", OMB_PHONE_TOKEN_FILE: turn.file });
    expect(await claim()).toEqual({ ok: true });
    turn.second();
    expect(await claim()).toEqual({ ok: true });
    expect(seen).toEqual(["Bearer turn-1-token", "Bearer turn-2-token"]);
    const stale = createPhoneClaim({ OMB_HARNESS_URL: url, OMB_PHONE_TOKEN: "turn-1-token" });
    expect(await stale()).toMatchObject({ ok: false });
  });

  it("computer control gate", async () => {
    const turn = turns("computer");
    const env = { OMB_CONTROL_TOKEN: "turn-1-token", OMB_CONTROL_TOKEN_FILE: turn.file };
    const client = createControlClient({ url: `${url}/api/internal/computer-control?botId=bot-1`, token: turnTokenReader(env, "OMB_CONTROL_TOKEN"), cacheMs: 0 });
    expect(await client.state(true)).toMatchObject({ held: false });
    turn.second();
    expect(await client.state(true)).toMatchObject({ held: false });
    expect(seen).toEqual(["Bearer turn-1-token", "Bearer turn-2-token"]);
    const stale = createControlClient({ url: `${url}/api/internal/computer-control?botId=bot-1`, token: "turn-1-token", cacheMs: 0 });
    expect(await stale.state(true)).toMatchObject({ held: true });
  });

  it("agents harness client", async () => {
    const turn = turns("agents");
    const client = harnessClientFromEnv({ OMB_HARNESS_URL: url, OMB_COMMS_TOKEN: "turn-1-token", OMB_COMMS_TOKEN_FILE: turn.file });
    await expect(client.api("/api/internal/bots")).resolves.toMatchObject({ bots: [] });
    turn.second();
    await expect(client.api("/api/internal/bots")).resolves.toMatchObject({ bots: [] });
    expect(seen).toEqual(["Bearer turn-1-token", "Bearer turn-2-token"]);
  });

  it("the local computer gate is handed the file path beside the token", () => {
    const gated = gatedLocalComputer(
      { command: "cua", args: [], env: {}, platform: "darwin", scope: "local-computer" },
      { url: "http://127.0.0.1:1/control", token: "t", tokenFile: "/data/computer-tokens/x.token" },
    );
    expect(gated.env).toMatchObject({ OMB_CONTROL_TOKEN: "t", OMB_CONTROL_TOKEN_FILE: "/data/computer-tokens/x.token" });
  });
});

describe("mcpSessionKey", () => {
  const servers = (token: string, extra = "1") => [
    { name: "atomic_accounts", command: "node", args: ["accounts-proxy.js"], env: [
      { name: "OMB_ACCOUNTS_TOKEN", value: token }, { name: "OMB_ACCOUNTS_TOKEN_FILE", value: "/data/accounts-tokens/x.token" }, { name: "OTHER", value: extra },
    ] },
    { type: "http", name: "remote", url: "https://example.invalid/mcp", headers: [{ name: "authorization", value: "Bearer fixed" }] },
  ];

  it("is unchanged by a new turn token that also travels by file", () => {
    expect(mcpSessionKey(servers("turn-1"))).toBe(mcpSessionKey(servers("turn-2")));
    expect(mcpSessionKey(servers("turn-1"))).not.toContain("turn-1");
  });

  it("still changes with any other session input, or a token with no file", () => {
    expect(mcpSessionKey(servers("t", "1"))).not.toBe(mcpSessionKey(servers("t", "2")));
    const envOnly = (token: string) => [{ name: "agents", command: "node", args: [], env: [{ name: "OMB_COMMS_TOKEN", value: token }] }];
    expect(mcpSessionKey(envOnly("turn-1"))).not.toBe(mcpSessionKey(envOnly("turn-2")));
    expect(mcpSessionKey(servers("t").slice(0, 1))).not.toBe(mcpSessionKey(servers("t")));
  });
});
