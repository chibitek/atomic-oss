// What the composer's Goal control sends, through the real server with a fake
// engine: the built /goal and /godmode commands start the goal the form
// describes, a timed run is refused while workspace GOD MODE is off (which is
// why the form switches those choices off), and the buttons' commands land.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { buildGoalCommand } from "../shared/personal-goal.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

type TestRun = { goal: string; status: string; maxTurns: number; godMode?: { endsAt: number } };
type TestBot = { id: string; threadId: string; messages: Array<{ goalRun?: TestRun }> };
type TestBody = { bot: TestBot; bots: TestBot[]; goalSummary: string; error?: string };

const root = process.cwd();
const servers: Array<{ child: ChildProcess; home: string }> = [];
const HOUR = 3_600_000;

async function launch(godMode: boolean): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "atomic-composer-goal-e2e-"));
  const data = join(home, ".atomic-app");
  mkdirSync(data, { recursive: true });
  const staticDir = join(home, "static");
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Composer goal test</title>");
  // The engine never reports the goal done, so each goal stays open to control.
  writeFileSync(join(data, "config.json"), JSON.stringify({
    ...(godMode ? { godMode: true } : {}),
    instances: { fixture: { driver: "claudeAgent", displayName: "Fixture", config: { cli: join(root, "server/testing/fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_REPLY_STATE: join(home, "replies"), FAKE_CLAUDE_REPLIES: JSON.stringify([
        'Started.\n<openmaus-goal>{"status":"needs-input","detail":"Which branch should I use?"}</openmaus-goal>',
      ]) } } },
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
  servers.push({ child, home });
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
const newBot = async (base: string) => (await api(base, "POST", "/api/bots", { name: "Sample Bot", modelSelection: { instanceId: "fixture", model: "claude-sonnet-5" } })).body.bot;
const send = (base: string, bot: TestBot, text: string) => api(base, "POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text });
const goalRun = async (base: string, bot: TestBot) =>
  (await api(base, "GET", "/api/bots")).body.bots.find((item) => item.id === bot.id)?.messages.findLast((message) => message.goalRun)?.goalRun;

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

it("starts the turn-limited goal the form describes, and takes the buttons' commands", async () => {
  const bot = await newBot(off);
  const objective = 'Rename "foo" to bar\nthen run the tests';
  const command = buildGoalCommand({ objective, maxTurns: 7, criterion: "every test passes" });
  expect(command).toBe('/goal --turns 7 --done "every test passes" Rename "foo" to bar\nthen run the tests');
  const started = await send(off, bot, command);
  expect(started.status, started.body.error).toBe(202);
  await expect.poll(async () => (await goalRun(off, bot))?.status, { timeout: 20_000 }).toBe("needs-input");
  const run = await goalRun(off, bot);
  expect(run).toMatchObject({ goal: objective, maxTurns: 7 });
  expect(run?.godMode).toBeUndefined();
  expect((await send(off, bot, "/goal status")).body.goalSummary).toContain("Turns: 1/7");
  // A second start is not a new goal: the control shows the open one instead.
  expect((await send(off, bot, buildGoalCommand({ objective: "Something else" }))).body.goalSummary).toContain("already has a goal");
  expect((await send(off, bot, "/goal stop")).body.goalSummary).toContain("stopped:");
  await expect.poll(async () => (await goalRun(off, bot))?.status, { timeout: 10_000 }).toBe("stopped");
}, 40_000);

it("starts a timed run for the hours chosen, and stops it", async () => {
  const bot = await newBot(on);
  const command = buildGoalCommand({ objective: "Ship the fix", hours: 4, criterion: 'the "done" label is set' });
  expect(command).toBe(`/godmode --hours 4 --done 'the "done" label is set' Ship the fix`);
  const before = Date.now();
  const started = await send(on, bot, command);
  expect(started.status, started.body.error).toBe(202);
  expect(started.body.goalSummary).toContain("GOD MODE run working: Ship the fix");
  await expect.poll(async () => (await goalRun(on, bot))?.godMode?.endsAt, { timeout: 20_000 }).toBeGreaterThan(before);
  const run = await goalRun(on, bot);
  expect(run?.goal).toBe("Ship the fix");
  expect(run!.godMode!.endsAt - before).toBeGreaterThan(4 * HOUR - 60_000);
  expect(run!.godMode!.endsAt - before).toBeLessThan(4 * HOUR + 60_000);
  expect((await send(on, bot, "/godmode stop")).status).toBe(202);
  await expect.poll(async () => (await goalRun(on, bot))?.status, { timeout: 10_000 }).toBe("stopped");
}, 40_000);

it("refuses a timed run while workspace GOD MODE is off", async () => {
  const bot = await newBot(off);
  const refused = await send(off, bot, buildGoalCommand({ objective: "Ship the fix", hours: 2 }));
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("GOD MODE on");
  expect(await goalRun(off, bot)).toBeUndefined();
}, 15_000);
