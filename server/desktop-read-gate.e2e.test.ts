// A bot's shell on the packaged desktop, through the real server.
//
// The server runs desktop-managed, with a stand-in for Electron's private
// port that hands it the per-launch owner capability. The owner (requests
// carrying that capability, as the app's windows do) makes a Private Bot and
// tells it something. Then a plain local process, which is all a bot's shell
// or MCP child is, tries to read it back.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verificationServerEnvironment } from "../scripts/control-omb.ts";
import { DESKTOP_READ_REFUSAL } from "./desktop-loopback-gate.ts";
import { SessionRegistry } from "./sessions.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const OWNER = "R".repeat(43);
const SECRET = "HERON-PRIVATE-4409 the offer I have not told anyone about";
const posixOnly = describe.skipIf(process.platform === "win32");

let child: ChildProcess;
let home: string;
let base: string;
let log = "";
let phone = "";
const ids: Record<string, string> = {};

type Caller = "owner" | "shell" | "phone";
type Body = {
  error?: string; environmentId?: string; instances?: Array<{ instanceId?: string; models?: { default?: string } }>;
  bot: { id: string; threadId: string };
  messages?: Array<{ role?: string; text?: string }>;
};
const call = async (as: Caller, method: string, path: string, body?: unknown): Promise<{ status: number; body: Body; text: string }> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(as === "owner" ? { "x-chibi-desktop-owner": OWNER } : {}),
      ...(as === "phone" ? { authorization: `Bearer ${phone}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = {} as Body;
  try { parsed = JSON.parse(text); } catch { parsed = {} as Body; }
  return { status: res.status, body: parsed, text };
};

async function waitFor(check: () => Promise<boolean>, ms = 60_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

posixOnly("a local process without a credential on the packaged desktop", () => {
  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-desktop-read-gate-"));
    mkdirSync(join(home, "tmp"));
    writeFileSync(join(home, "config.json"), JSON.stringify({
      instances: { personalAcp: { driver: "customAcp", displayName: "Personal AI", config: { cli: FAKE_CLI } } },
    }));
    const registry = new SessionRegistry({ file: join(home, "sessions.json") });
    phone = registry.issue({ label: "Owner's iPhone", scopes: ["admin", "client"] }).token;
    registry.close();
    const port = await freePortBlock([0, 1]);
    base = `http://127.0.0.1:${port}`;
    // Stand-in for Electron's private child port: it delivers the capability
    // and nothing else.
    const prelude = `data:text/javascript,${encodeURIComponent(`
      Object.defineProperty(process, 'parentPort', { value: {
        on(event, fn) { queueMicrotask(() => fn({ data: { type: 'openmausbot:desktop-mutation-token', token: '${OWNER}' } })); },
        postMessage() {},
      }});
    `)}`;
    child = spawn(process.execPath, ["--import", prelude, join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...verificationServerEnvironment({}, home, port), ...(process.env.PATH ? { PATH: process.env.PATH } : {}), OMB_DESKTOP_PARENT: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk) => { log += String(chunk); });
    child.stderr?.on("data", (chunk) => { log += String(chunk); });
    expect(await waitFor(async () => (await call("owner", "GET", "/api/bots")).status === 200), log.slice(-3_000)).toBe(true);
    expect(await waitFor(async () => {
      const instances = (await call("owner", "GET", "/api/instances")).body.instances;
      return Boolean(instances?.find((instance) => instance.instanceId === "personalAcp")?.models?.default);
    }), log.slice(-3_000)).toBe(true);
    const owned = await call("owner", "PUT", "/api/engine-owners/personalAcp", { owner: "personal" });
    expect(owned.status, owned.text).toBe(200);
    const created = await call("owner", "POST", "/api/personal-bot", { name: "Sunny" });
    expect(created.status, created.text).toBe(201);
    ids.bot = created.body.bot.id;
    ids.thread = created.body.bot.threadId;
    const sent = await call("owner", "POST", `/api/bots/${ids.bot}/messages`, { text: SECRET, threadId: ids.thread });
    expect(sent.status, sent.text).toBe(202);
    expect(await waitFor(async () => {
      const { body } = await call("owner", "GET", `/api/threads/${ids.thread}/messages`);
      return (body.messages ?? []).some((message) => message.role === "user" && message.text?.includes("HERON-PRIVATE-4409"));
    }, 30_000), log.slice(-3_000)).toBe(true);
  }, 150_000);

  afterAll(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    if (home) await removeTempDir(home);
  });

  it("cannot read the Private Bot's thread, search, exports, the bot list, settings or connections", async () => {
    for (const path of [
      `/api/threads/${ids.thread}/messages`,
      `/api/threads/${ids.thread}/export`,
      `/api/bots/${ids.bot}`,
      "/api/bots?messages=50",
      "/api/search?q=HERON-PRIVATE-4409",
      "/api/personal-bot",
      "/api/config",
      "/api/mcp/servers",
      "/api/instances",
      "/api/events",
    ]) {
      const refused = await call("shell", "GET", path);
      expect(refused.status, path).toBe(403);
      expect(refused.body.error, path).toBe(DESKTOP_READ_REFUSAL);
      for (const leaked of ["HERON-PRIVATE-4409", "Sunny", ids.thread]) expect(refused.text, path).not.toContain(leaked);
    }
  });

  it("cannot change anything either", async () => {
    expect((await call("shell", "POST", `/api/bots/${ids.bot}/messages`, { text: "hello", threadId: ids.thread })).status).toBe(403);
  });

  it("lets the desktop app and the owner's paired phone read the same thread", async () => {
    for (const as of ["owner", "phone"] as const) {
      const transcript = await call(as, "GET", `/api/threads/${ids.thread}/messages`);
      expect(transcript.status, as).toBe(200);
      expect(transcript.text, as).toContain("HERON-PRIVATE-4409");
      expect((await call(as, "GET", "/api/search?q=HERON-PRIVATE-4409")).status, as).toBe(200);
    }
  });

  it("still answers what is anonymous by design", async () => {
    const health = await call("shell", "GET", "/api/health");
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ app: "openmausbot", pid: child.pid });
    expect((await call("shell", "GET", "/api/brand")).status).toBe(200);
    const descriptor = await call("shell", "GET", "/.well-known/openmausbot/environment");
    expect(descriptor.status).toBe(200);
    expect(descriptor.body.environmentId).toMatch(/^[0-9a-f-]{36}$/i);
    const sessions = await call("shell", "GET", "/api/auth/sessions");
    expect(sessions.status).toBe(200);
    expect(sessions.text).not.toContain(phone);
    // A wrong pairing code is refused for being wrong, not for lacking the capability.
    const pair = await call("shell", "POST", "/api/auth/pair", { code: "000000" });
    expect(pair.status).not.toBe(403);
  });
});
