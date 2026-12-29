// Settings > Permissions end to end: the real server against the fake ACP
// CLI (in the style of decision-log-wiring.test.ts). An Ask rule holds the
// card and says why; a Block rule declines without a card and logs the rule;
// HTTP may tighten but never loosen.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DecisionRow } from "./decision-log.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = "http://127.0.0.1:" + PORT;
const posixOnly = describe.skipIf(process.platform === "win32");

let child: ChildProcess;
let home: string;
let stderr = "";

interface ApiBody {
  bot?: { id: string };
  bots?: Array<{ id: string; messages?: BotMessage[] }>;
  decisions?: DecisionRow[];
  settings?: { rules: unknown[]; localExecution: string };
  code?: string;
  [key: string]: unknown;
}
type BotMessage = { kind: string; card?: { requestId?: string; answered?: string; held?: string; heldCode?: string }; tool?: { name: string; ok?: boolean } };

const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: ApiBody }> => {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as ApiBody };
};

async function waitForDecision(pred: (r: DecisionRow) => boolean, ms = 30_000): Promise<DecisionRow | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const { body } = await api("GET", "/api/decisions");
    const row = (body.decisions ?? []).filter(pred).at(-1);
    if (row) return row;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function botMessages(botId: string) {
  const { body } = await api("GET", "/api/bots");
  return (body.bots ?? []).find((b) => b.id === botId)?.messages ?? [];
}

async function waitForBotCard(botId: string, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const card = (await botMessages(botId)).find((m) => m.kind === "options" && m.card?.requestId && !m.card.answered);
    if (card) return card;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

/** A bot whose fake engine asks permission to run "echo hi" (tool "shell"). */
async function makePermissionBot(name: string) {
  const created = await api("POST", "/api/bots", { settings: { approvalMode: "ask" } });
  expect(created.status).toBe(201);
  const id = created.body.bot!.id;
  const patched = await api("PATCH", "/api/bots/" + id, { name, modelSelection: { instanceId: "grok", model: "fake-model" } });
  expect(patched.status).toBe(200);
  return patched.body.bot ?? { id };
}

const askRule = { id: "ask-echo", decision: "ask", description: "Always ask before echo", action: "shell", match: "echo", app: "", enabled: true };
const blockRule = { id: "block-echo", decision: "block", description: "Never run echo", action: "shell", match: "echo hi", app: "", enabled: true };

posixOnly("Settings > Permissions at the permission gate", () => {
  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-permissions-e2e-"));
    mkdirSync(join(home, ".atomic-app"), { recursive: true });
    writeFileSync(join(home, ".atomic-app", "config.json"), JSON.stringify({
      instances: { grok: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_CLI, fullAuto: false } } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (c) => (stderr += c));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try { if ((await fetch(BASE + "/api/health")).ok) break; } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error("server never came up. stderr:\n" + stderr);
      await new Promise((r) => setTimeout(r, 150));
    }
  }, 40_000);

  afterAll(async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  });

  it("starts from the defaults, with no desktop bridge outside Electron", async () => {
    const { status, body } = await api("GET", "/api/permissions");
    expect(status).toBe(200);
    expect(body).toEqual({ settings: { version: 1, rules: [], localExecution: "approval-level" }, loadError: null, desktopConfirmation: false });
  });

  it("an Ask rule holds the card and says why", async () => {
    expect((await api("PUT", "/api/permissions", { version: 1, rules: [askRule], localExecution: "approval-level" })).status).toBe(200);
    const bot = await makePermissionBot("Asker");
    expect((await api("POST", "/api/bots/" + bot.id + "/messages", { text: "run it" })).status).toBe(202);
    const card = await waitForBotCard(bot.id);
    expect(card, "no approval card ever appeared").not.toBeNull();
    expect(card!.card!.heldCode).toBe("approval.held.rule");
    const row = await waitForDecision((r) => r.decision === "card-shown" && r.botId === bot.id);
    expect(row?.source).toBe("permission-rule");
  }, 60_000);

  it("a Block rule declines without a card and logs the rule", async () => {
    expect((await api("PUT", "/api/permissions", { version: 1, rules: [askRule, blockRule], localExecution: "approval-level" })).status).toBe(200);
    const bot = await makePermissionBot("Blocked");
    expect((await api("POST", "/api/bots/" + bot.id + "/messages", { text: "run it" })).status).toBe(202);
    const row = await waitForDecision((r) => r.decision === "auto-denied" && r.botId === bot.id);
    expect(row, "the block never reached the decision log").not.toBeNull();
    expect(row!.source).toBe("permission-rule");
    expect(row!.rule).toBe("Never run echo");
    expect(row!.tool).toBe("shell");
    const messages = await botMessages(bot.id);
    expect(messages.some((m) => m.kind === "options" && m.card?.requestId)).toBe(false);
  }, 60_000);

  it("refuses loosening over HTTP", async () => {
    const removed = await api("PUT", "/api/permissions", { version: 1, rules: [askRule], localExecution: "approval-level" });
    expect(removed.status).toBe(403);
    expect(removed.body.code).toBe("needs-desktop-confirmation");
    const always = await api("PUT", "/api/permissions", { version: 1, rules: [askRule, blockRule], localExecution: "always" });
    expect(always.status).toBe(403);
    expect((await api("GET", "/api/permissions")).body.settings?.rules).toHaveLength(2);
  });
});
