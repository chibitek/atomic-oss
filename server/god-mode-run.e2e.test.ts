// A GOD MODE run through the real server: /godmode starts a timed goal that
// keeps going through a blocker and a question (each would stop an ordinary
// /goal) until the goal is done, and logs what it decided for the person.
// Without GOD MODE on, /godmode is refused.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

type TestMessage = { text?: string; goalRun?: { status: string; godMode?: { endsAt: number; log: Array<{ stop: string; action: string }> } } };
type TestBot = { id: string; threadId: string; messages: TestMessage[] };
type TestBody = { bot: TestBot; bots: TestBot[]; goalSummary: string; error?: string };

const root = process.cwd();
const servers: Array<{ child: ChildProcess; home: string; base: string }> = [];

async function launch(godMode: boolean): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "atomic-god-mode-run-e2e-"));
  const data = join(home, ".atomic-app");
  mkdirSync(data, { recursive: true });
  const staticDir = join(home, "static");
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>GOD MODE run test</title>");
  writeFileSync(join(data, "config.json"), JSON.stringify({
    ...(godMode ? { godMode: true } : {}),
    instances: { fixture: { driver: "claudeAgent", displayName: "Fixture", config: { cli: join(root, "server/testing/fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_REPLY_STATE: join(home, "replies"), FAKE_CLAUDE_REPLIES: JSON.stringify([
        'Tried the deploy key.\n<openmaus-goal>{"status":"blocked","detail":"Codex subscription exhausted"}</openmaus-goal>',
        'Need a choice.\n<openmaus-goal>{"status":"needs-input","detail":"Which branch should I use?"}</openmaus-goal>',
        'Done and verified.\n<openmaus-goal>{"status":"completed","detail":"Shipped","evidence":["tests pass"]}</openmaus-goal>',
      ]) } },
    asker: { driver: "claudeAgent", displayName: "Asker", config: { cli: join(root, "server/testing/fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_ASK: "1", FAKE_CLAUDE_TOOL_LOG: join(home, "tools.ndjson"),
        FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "git push --force origin main" } }, { name: "Bash", input: { command: "pnpm test" } }]),
        FAKE_CLAUDE_REPLY_STATE: join(home, "asker-replies"),
        FAKE_CLAUDE_REPLIES: JSON.stringify(['Tests pass; skipped the force push.\n<openmaus-goal>{"status":"completed","detail":"Done"}</openmaus-goal>']) } } },
  }));
  const port = await freePortBlock([0, 1]);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(root, "server/index.ts")], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1), OMB_STATIC_DIR: staticDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => { stderr += chunk; });
  servers.push({ child, home, base });
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null) throw new Error(stderr);
    try { if ((await fetch(`${base}/api/health`)).ok) return base; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(stderr);
}

async function api(base: string, method: string, path: string, body?: unknown) {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() as TestBody };
}

let on: string;
let off: string;
beforeAll(async () => {
  [on, off] = await Promise.all([launch(true), launch(false)]);
}, 30_000);
afterAll(async () => {
  for (const { child, home } of servers) {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  }
});

it("works through a blocker and a question to completion, and logs both", async () => {
  const bot = (await api(on, "POST", "/api/bots", { name: "Sample Bot", modelSelection: { instanceId: "fixture", model: "claude-sonnet-5" } })).body.bot;
  const command = await api(on, "POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text: '/godmode --done "tests pass" Ship the fix' });
  expect(command.status, command.body.error).toBe(202);
  expect(command.body.goalSummary).toContain("GOD MODE run working");
  let run: TestMessage["goalRun"];
  await expect.poll(async () => {
    const page = await api(on, "GET", "/api/bots");
    run = page.body.bots.find((item) => item.id === bot.id)?.messages.find((message) => message.goalRun)?.goalRun;
    return run?.status;
  }, { timeout: 20_000 }).toBe("completed");
  expect(run?.godMode?.endsAt).toBeGreaterThan(Date.now());
  const decided = run?.godMode?.log.map((entry) => `${entry.stop}:${entry.action}`);
  expect(decided).toEqual(expect.arrayContaining(["paid-key:approved", "check-in:continued", "question:answered"]));
}, 30_000);

it("refuses /godmode while GOD MODE is off", async () => {
  const bot = (await api(off, "POST", "/api/bots", { name: "Sample Bot", modelSelection: { instanceId: "fixture", model: "claude-sonnet-5" } })).body.bot;
  const command = await api(off, "POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text: "/godmode Ship the fix" });
  expect(command.status).toBe(409);
  expect(command.body.error).toContain("GOD MODE on");
}, 15_000);

it("approves ordinary calls and refuses a hard-limit call during a run, even on an engine with its own Full", async () => {
  const bot = (await api(on, "POST", "/api/bots", { name: "Sample Asker", modelSelection: { instanceId: "asker", model: "claude-sonnet-5" } })).body.bot;
  const command = await api(on, "POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text: "/godmode Run the tests" });
  expect(command.status, command.body.error).toBe(202);
  const log = join(servers.find((server) => server.base === on)!.home, "tools.ndjson");
  await expect.poll(() => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  type Call = { requested: { command: string }; answer: unknown; ran: unknown };
  const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Call);
  const force = calls.find((call) => call.requested.command.includes("--force"));
  const tests = calls.find((call) => call.requested.command === "pnpm test");
  // Both were asked through the harness (a run never hands the engine its own Full).
  expect(force?.answer).toBeTruthy();
  expect(force?.ran).toBeNull();
  expect(JSON.stringify(force?.answer)).toContain("never force pushes");
  expect(tests?.ran).toEqual({ command: "pnpm test" });
  await expect.poll(async () => {
    const page = await api(on, "GET", "/api/bots");
    const run = page.body.bots.find((item) => item.id === bot.id)?.messages.find((message) => message.goalRun)?.goalRun;
    return run?.godMode?.log.map((entry) => entry.action);
  }, { timeout: 10_000 }).toEqual(expect.arrayContaining(["blocked", "approved"]));
}, 40_000);
