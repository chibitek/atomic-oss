// A teammate that pauses on a card reports it to the bot that handed it the
// work, straight away: a line in the delegator's conversation and one wake of
// the delegator, whose next turn is told the teammate is waiting on the
// person. The real server runs against the fake ACP CLI in "permission" mode
// (every turn asks to run `echo hi`).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 28800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "delegation-waiting-fixture-capability";
const posixOnly = describe.skipIf(process.platform === "win32");

let child: ChildProcess;
let home: string;
let log = "";

const api = async (method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

async function waitFor<T>(read: () => Promise<T | null | undefined>, ms = 30_000): Promise<T | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

const messages = async (threadId: string) => ((await api("GET", `/api/threads/${threadId}/messages`)).body.messages ?? []) as any[];
const openCard = (threadId: string) =>
  waitFor(async () => (await messages(threadId)).find((m) => m.card?.requestId && !m.card.answered) ?? null);

async function makeBot(name: string) {
  const created = await api("POST", "/api/bots", { name });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const patched = await api("PATCH", `/api/bots/${created.body.bot.id}`, { modelSelection: { instanceId: "grok", model: "fake-model" } });
  expect(patched.status).toBe(200);
  return created.body.bot as { id: string; threadId: string };
}

posixOnly("a delegated teammate waiting on the person", () => {
  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-delegation-waiting-"));
    const data = join(home, ".atomic-app");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({
      features: { allBotCollaboration: true },
      instances: { grok: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_CLI, fullAuto: false } } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        HOME: home, OMB_PORT: String(PORT), OMB_WEBHOOK_PORT: String(PORT + 1),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.on("data", (c) => (log += c));
    child.stderr!.on("data", (c) => (log += c));
    const up = await waitFor(async () => (await fetch(`${BASE}/api/health`).catch(() => null))?.ok, 20_000);
    if (!up) throw new Error(`server never came up:\n${log}`);
  }, 40_000);

  afterAll(async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  });

  it("tells the delegator at once and wakes it to tell the person", async () => {
    const opener = await makeBot("Opener");
    const helper = await makeBot("Helper");
    expect((await api("POST", `/api/bots/${opener.id}/messages`, { text: "run it" })).status).toBe(202);
    const own = await openCard(opener.threadId);
    expect(own, `the opener never asked:\n${log.slice(-2_000)}`).not.toBeNull();

    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST", headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId: opener.id, threadId: opener.threadId }),
    });
    expect(minted.status).toBe(201);
    const { token } = await minted.json() as { token: string };
    const delegated = await api("POST", "/api/internal/delegate-bot", { toBotId: helper.id, message: "run it" }, token);
    expect(delegated.status, JSON.stringify(delegated.body)).toBeLessThan(300);

    // The opener's turn ends; the handoff runs and the helper stops on its card.
    expect((await api("POST", `/api/threads/${opener.threadId}/respond`, { requestId: own!.card.requestId, behavior: "allow" })).status).toBe(200);
    const helperCard = await openCard(helper.threadId);
    expect(helperCard, `the helper never asked:\n${log.slice(-2_000)}`).not.toBeNull();

    const notice = await waitFor(async () =>
      (await messages(opener.threadId)).find((m) => m.kind === "activity" && m.tool?.name?.startsWith("@Helper is waiting on you: approve")) ?? null);
    expect(notice, "the opener's conversation never heard the helper was waiting").not.toBeNull();

    // The wake is a fresh opener turn; in permission mode every turn asks,
    // so a new open card on the opener is that turn.
    const woke = await openCard(opener.threadId);
    expect(woke, `the opener was never woken:\n${log.slice(-2_000)}`).not.toBeNull();
    expect(woke!.card.requestId).not.toBe(own!.card.requestId);
  }, 90_000);
});
