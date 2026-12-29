// Workspace GOD MODE end to end. The real server runs against the fake ACP
// CLI with a stand-in for Electron's private utility-process port, and the
// real Electron coordinator (electron/god-mode-trusted.cjs) drives the
// turn-on handshake across it, exactly as the desktop app does.
//
//   1. the HTTP config API cannot turn GOD MODE on (a bot's shell can call it)
//   2. with GOD MODE on, an Ask bot's permission request is answered without
//      a card, and "Ask me before contacting other bots" is skipped, in a
//      routine run; no bot record is rewritten
//   3. a bot's question still reaches the person as a card
//   4. an engine with no Full of its own (a custom ACP engine, like Atomic
//      Engine) is covered too: the harness answers its tool permission and
//      logs it as `god-mode`, while its question still reaches the person
//   5. turning it off over HTTP works, stops a turn it elevated, and the next
//      permission asks again, on both kinds of engine
//      (and a selection it sends as a permission request is a question too)
//   6. a shared (hosted) workspace refuses it even when it is saved on: both
//      kinds of engine still ask
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
// PORT and PORT + 1 (webhook) for the local server, PORT + 2 and PORT + 3 for
// the shared-workspace one: probe all four, never trust a random pick.
const PORT = await freePortBlock([0, 1, 2, 3], 29_800, 9_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const { createTrustedGodModeCoordinator } = createRequire(import.meta.url)("../electron/god-mode-trusted.cjs") as {
  createTrustedGodModeCoordinator: (options: { randomId: () => string }) => {
    request(proc: { postMessage(message: object): void }, enabled: boolean): Promise<{ godMode: boolean }>;
    receive(proc: object, message: unknown): boolean;
  };
};

let child: ChildProcess;
let home: string;
let inbox: string;
let outbox: string;
let log = "";
let relay: ReturnType<typeof setInterval> | undefined;
let sent = 0;

// Electron's side of the private port: messages land in `inbox` for the
// server's parentPort, and everything it posts back arrives in `outbox`.
const electronProc = {
  postMessage(message: object) {
    const name = `${String(++sent).padStart(8, "0")}.json`;
    writeFileSync(join(inbox, `${name}.tmp`), JSON.stringify(message));
    renameSync(join(inbox, `${name}.tmp`), join(inbox, name));
  },
};
const coordinator = createTrustedGodModeCoordinator({ randomId: randomUUID });
const { createTrustedApprovalModeCoordinator } = createRequire(import.meta.url)("../electron/approval-trusted-mode.cjs") as {
  createTrustedApprovalModeCoordinator: (options: { randomId: () => string }) => {
    request(proc: { postMessage(message: object): void }, botId: string, mode: string, options: object): Promise<object>;
    receive(proc: object, message: unknown): boolean;
  };
};
const approvals = createTrustedApprovalModeCoordinator({ randomId: randomUUID });

const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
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
    await new Promise((r) => setTimeout(r, 200));
  }
}

const threadMessages = async (threadId: string): Promise<any[]> =>
  (await api("GET", `/api/threads/${threadId}/messages`)).body.messages ?? [];
const decisionsFor = async (threadId: string): Promise<any[]> =>
  ((await api("GET", "/api/decisions?limit=500")).body.decisions ?? []).filter((row: any) => row.threadId === threadId);
const openCard = (messages: any[]) =>
  messages.find((m) => m.kind === "options" && m.card?.requestId && !m.card.answered);

/** Left at Atomic's own level (Auto) unless a level is picked for it. */
async function makeBot(name: string, instanceId: string, patch: Record<string, unknown> = {}, picked?: string) {
  const created = await api("POST", "/api/bots", { name, ...(picked ? { settings: { approvalMode: picked } } : {}) });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const patched = await api("PATCH", `/api/bots/${created.body.bot.id}`, { modelSelection: { instanceId, model: "fake-model" }, ...patch });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  return patched.body.bot as { id: string; threadId: string; approvalMode?: string; approvePeerComms?: boolean };
}

async function send(bot: { id: string; threadId: string }, text: string) {
  const sentMessage = await api("POST", `/api/bots/${bot.id}/messages`, { text, threadId: bot.threadId });
  expect(sentMessage.status, JSON.stringify(sentMessage.body)).toBe(202);
}

async function runRoutine(botId: string, prompt: string): Promise<string> {
  const created = await api("POST", "/api/routines", {
    name: "GOD MODE fixture", prompt, botId, enabled: false,
    schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const started = await api("POST", `/api/routines/${created.body.routine.id}/run`);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const run = await waitFor(async () =>
    (await api("GET", "/api/routines")).body.runs.find((candidate: any) => candidate.id === started.body.run.id && candidate.threadId), 15_000);
  expect(run, "routine execution thread was not created").not.toBeNull();
  return run.threadId as string;
}

posixOnly("workspace GOD MODE", () => {
  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-god-mode-"));
    inbox = join(home, "port-inbox");
    outbox = join(home, "port-outbox");
    mkdirSync(inbox);
    mkdirSync(outbox);
    // The fake Grok and Kimi engines count as signed in: a
    // signed-out pinned engine would hand its turns to the next subscription.
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    mkdirSync(join(home, ".kimi-code", "credentials"), { recursive: true });
    writeFileSync(join(home, ".kimi-code", "credentials", "kimi-code.json"), "{}");
    const data = join(home, ".atomic-app");
    mkdirSync(data, { recursive: true });
    const acp = (mode: string) => ({ driver: "grokAgent", environment: { FAKE_ACP_MODE: mode }, config: { cli: FAKE_CLI, fullAuto: false } });
    writeFileSync(join(data, "config.json"), JSON.stringify({
      features: { allBotCollaboration: true },
      instances: {
        grokPermission: acp("permission"),
        grokPayment: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "permission", FAKE_ACP_PERMISSION_TOOL_CALL: JSON.stringify({ kind: "execute", rawInput: { command: "stripe charges create --amount 1" } }) }, config: { cli: FAKE_CLI } },
        grokQuestion: acp("question"),
        grokDelegate: acp("delegate-peer"),
        grok: acp("happy"),
        grokHang: acp("hang"),
        // No Full of its own (supportsApprovalMode): GOD MODE reaches it only
        // through the harness answering its permission requests.
        customPermission: { driver: "customAcp", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_CLI } },
        customQuestion: { driver: "customAcp", environment: { FAKE_ACP_MODE: "question" }, config: { cli: FAKE_CLI } },
        // A selection the agent sends as a permission request.
        customSelect: { driver: "customAcp", environment: { FAKE_ACP_MODE: "select" }, config: { cli: FAKE_CLI } },
        kimiSelect: { driver: "kimiAgent", environment: { FAKE_ACP_MODE: "select" }, config: { cli: FAKE_CLI } },
      },
    }));
    const desktopPrelude = `data:text/javascript,${encodeURIComponent(`
      const { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const inbox = ${JSON.stringify(inbox)};
      const outbox = ${JSON.stringify(outbox)};
      const listeners = [];
      let posted = 0;
      Object.defineProperty(process, "parentPort", {
        value: {
          on(event, callback) { if (event === "message") listeners.push(callback); },
          postMessage(message) {
            const file = join(outbox, String(++posted).padStart(8, "0") + ".json");
            // Complete before it is visible: the relay reads this folder on a timer.
            writeFileSync(outbox + ".part", JSON.stringify(message));
            renameSync(outbox + ".part", file);
          },
        },
      });
      setInterval(() => {
        for (const file of readdirSync(inbox).filter((name) => name.endsWith(".json")).sort()) {
          const path = join(inbox, file);
          const message = JSON.parse(readFileSync(path, "utf8"));
          unlinkSync(path);
          for (const listener of listeners) listener({ data: message });
        }
      }, 20).unref();
    `)}`;
    child = spawn(process.execPath, ["--import", desktopPrelude, join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home, USERPROFILE: home, OMB_PORT: String(PORT), OMB_WEBHOOK_PORT: String(PORT + 1),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.on("data", (c) => (log += c));
    child.stderr!.on("data", (c) => (log += c));
    // Feed the server's replies to the Electron coordinator, in order.
    relay = setInterval(() => {
      for (const file of readdirSync(outbox).sort()) {
        const path = join(outbox, file);
        const message = JSON.parse(readFileSync(path, "utf8"));
        unlinkSync(path);
        if (!coordinator.receive(electronProc, message)) approvals.receive(electronProc, message);
      }
    }, 20);
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`server never came up:\n${log}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }, 40_000);

  afterAll(async () => {
    if (relay) clearInterval(relay);
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  });

  it("cannot be turned on through the HTTP config API", async () => {
    for (const body of [{ godMode: true }, { godMode: true, language: "fr" }, { godMode: "on" }]) {
      const refused = await api("PATCH", "/api/config", body);
      expect(refused.status, JSON.stringify(body)).toBe(403);
    }
    const config = (await api("GET", "/api/config")).body;
    expect(config.godMode).toEqual({ enabled: false, available: true });
    expect(config.language).not.toBe("fr");
    expect(JSON.parse(readFileSync(join(home, ".atomic-app", "config.json"), "utf8")).godMode).toBeUndefined();
  });

  it("runs every bot without permission or peer-approval cards, but questions still wait", async () => {
    // The fake delegator hands work to the first bot it lists: keep only Helper
    // visible, and in Asker's reach (the built-in Chibi cannot be archived).
    for (const bot of (await api("GET", "/api/bots?messages=0")).body.bots as Array<{ id: string; builtin?: string }>) {
      if (bot.builtin) continue;
      expect((await api("PATCH", `/api/bots/${bot.id}`, { hidden: true })).status).toBe(200);
    }
    const helper = await makeBot("Helper", "grok");
    const asker = await makeBot("Asker", "grokDelegate", { approvePeerComms: true, peers: [helper.id] });
    expect(asker.approvePeerComms).toBe(true);

    await expect(coordinator.request(electronProc, true)).resolves.toEqual({ godMode: true });
    expect((await api("GET", "/api/config")).body.godMode).toEqual({ enabled: true, available: true });
    expect(existsSync(join(home, ".atomic-app", "god-mode-grant.json"))).toBe(false);

    // "Ask me before contacting other bots" is skipped, here in a routine run.
    const runThread = await runRoutine(asker.id, "hey @Helper please pick this up");
    const delegated = await waitFor(async () => {
      const messages = await threadMessages(runThread);
      expect(messages.some((m) => m.kind === "options" && m.card?.tool === "delegate_bot"), "a peer-approval card appeared under GOD MODE").toBe(false);
      const helperMessages = await threadMessages(helper.threadId);
      return helperMessages.some((m) => m.role === "bot" && m.kind === "text" && m.text?.includes("hello from fake acp")) ? true : null;
    });
    expect(delegated, `the delegation never ran:\n${log.slice(-2_000)}`).toBe(true);

    // A bot's permission request is answered for the person.
    const worker = await makeBot("Worker", "grokPermission");
    expect(worker.approvalMode).toBe("auto");
    await send(worker, "run it");
    const answered = await waitFor(async () => {
      const messages = await threadMessages(worker.threadId);
      expect(openCard(messages), "a permission card appeared under GOD MODE").toBeUndefined();
      return messages.some((m) => m.role === "bot" && m.kind === "text" && m.text?.includes("handled the permission decision"))
        ? messages : null;
    });
    expect(answered, `the permission was never answered:\n${log.slice(-2_000)}`).not.toBeNull();
    // Answered without a word in the chat; the decision log has it.
    expect(answered!.some((m) => m.kind === "activity" && m.tool?.name?.startsWith("approved "))).toBe(false);
    expect(await waitFor(async () => (await decisionsFor(worker.threadId)).find((row) => row.decision === "auto-approved") ?? null))
      .toMatchObject({ botId: worker.id, source: "god-mode" });

    // Money is one of the few things GOD MODE leaves to the person.
    const payer = await makeBot("Payer", "grokPayment");
    await send(payer, "charge it");
    const payment = await waitFor(async () => openCard(await threadMessages(payer.threadId)) ?? null);
    expect(payment?.card, `the payment was not held:\n${log.slice(-2_000)}`).toBeTruthy();
    expect((await decisionsFor(payer.threadId)).some((row) => row.decision === "auto-approved")).toBe(false);
    await api("POST", `/api/bots/${payer.id}/interrupt`, {}).catch(() => undefined);

    // A question is for the person, whatever the approval level.
    const curious = await makeBot("Curious", "grokQuestion");
    await send(curious, "ask me something");
    const question = await waitFor(async () => openCard(await threadMessages(curious.threadId)));
    expect(question?.card, `no question card appeared:\n${log.slice(-2_000)}`).toMatchObject({ subtitle: "Which color?" });
    await api("POST", `/api/bots/${curious.id}/interrupt`, {}).catch(() => undefined);

    // An engine with no Full of its own: the harness answers the permission.
    const custom = await makeBot("Custom worker", "customPermission");
    expect(custom.approvalMode).toBe("auto");
    await send(custom, "run it");
    const customAnswered = await waitFor(async () => {
      const messages = await threadMessages(custom.threadId);
      expect(openCard(messages), "a permission card appeared for a custom ACP engine under GOD MODE").toBeUndefined();
      return messages.some((m) => m.role === "bot" && m.kind === "text" && m.text?.includes("handled the permission decision"))
        ? messages : null;
    });
    expect(customAnswered, `the custom engine's permission was never answered:\n${log.slice(-2_000)}`).not.toBeNull();
    expect(customAnswered!.some((m) => m.kind === "activity" && m.tool?.name?.startsWith("approved "))).toBe(false);
    const logged = await waitFor(async () => (await decisionsFor(custom.threadId)).find((row) => row.decision === "auto-approved"));
    expect(logged).toMatchObject({ botId: custom.id, source: "god-mode" });
    expect((await decisionsFor(custom.threadId)).some((row) => row.decision === "card-shown")).toBe(false);

    // ...and its question still reaches the person.
    const customCurious = await makeBot("Custom curious", "customQuestion");
    await send(customCurious, "ask me something");
    const customQuestion = await waitFor(async () => openCard(await threadMessages(customCurious.threadId)));
    expect(customQuestion?.card, `no question card appeared for a custom engine:\n${log.slice(-2_000)}`).toMatchObject({ subtitle: "Which color?" });
    expect((await decisionsFor(customCurious.threadId)).find((row) => row.decision === "card-shown")).toMatchObject({ source: "question" });
    await api("POST", `/api/bots/${customCurious.id}/interrupt`, {}).catch(() => undefined);

    // A selection sent over the permission channel is a question by its
    // shape, on any engine: GOD MODE never picks for the person.
    const pickers: Array<{ id: string; threadId: string }> = [];
    for (const instanceId of ["customSelect", "kimiSelect"]) {
      const picker = await makeBot(`Picker ${instanceId}`, instanceId);
      pickers.push(picker);
      await send(picker, "deploy it");
      const selection = await waitFor(async () => openCard(await threadMessages(picker.threadId)));
      expect(selection?.card, `${instanceId}: no selection card under GOD MODE:\n${log.slice(-2_000)}`).toMatchObject({
        title: "Your bot has a question", subtitle: "Where should I deploy?", options: ["Staging", "Production", "Cancel"],
      });
      const rows = await decisionsFor(picker.threadId);
      expect(rows.some((row) => row.decision === "auto-approved"), instanceId).toBe(false);
      expect(rows.find((row) => row.decision === "card-shown"), instanceId).toMatchObject({ source: "question" });
      // The person's pick reaches the agent as an answer.
      expect((await api("POST", `/api/threads/${picker.threadId}/respond`, { requestId: selection.card.requestId, behavior: "answer", message: "Staging" })).status).toBeLessThan(300);
      const answered = await waitFor(async () => (await threadMessages(picker.threadId))
        .some((m) => m.role === "bot" && m.kind === "text" && m.text?.includes("answered the selection")) || null);
      expect(answered, `${instanceId}: the selection answer never reached the agent:\n${log.slice(-2_000)}`).toBe(true);
    }

    // No bot record was rewritten: every level is still the bot's own.
    const bots = (await api("GET", "/api/bots?messages=0")).body.bots as Array<{ id: string; approvalMode?: string; approvePeerComms?: boolean; tasks?: Array<{ approvalMode?: string }> }>;
    for (const id of [worker.id, asker.id, helper.id, curious.id, custom.id, customCurious.id, ...pickers.map((picker) => picker.id)]) {
      const bot = bots.find((candidate) => candidate.id === id)!;
      expect([bot.approvalMode, ...(bot.tasks ?? []).map((task) => task.approvalMode)].every((mode) => (mode ?? "auto") === "auto")).toBe(true);
    }
    expect(bots.find((bot) => bot.id === asker.id)?.approvePeerComms).toBe(true);
  }, 120_000);

  it("leaves a bot or thread on the level a person picked for it, until they pick GOD MODE there", async () => {
    const wire = async (id: string) => (await api("GET", "/api/bots?messages=0")).body.bots.find((bot: { id: string }) => bot.id === id);
    const asksFirst = async (bot: { id: string; threadId: string }, why: string) => {
      await send(bot, "run it");
      const card = await waitFor(async () => openCard(await threadMessages(bot.threadId)));
      expect(card, `${why}:\n${log.slice(-2_000)}`).not.toBeNull();
      await api("POST", `/api/threads/${bot.threadId}/respond`, { requestId: card.card.requestId, behavior: "deny" });
      expect(await waitFor(async () => (await wire(bot.id)).busy ? null : true)).toBe(true);
    };
    const runsAlone = async (bot: { id: string; threadId: string }) => {
      await send(bot, "run it");
      expect(await waitFor(async () => {
        expect(openCard(await threadMessages(bot.threadId)), "a permission card appeared under GOD MODE").toBeUndefined();
        return (await decisionsFor(bot.threadId)).some((row) => row.decision === "auto-approved") || null;
      }), log.slice(-2_000)).toBe(true);
    };

    // Manual picked while making the bot.
    const manual = await makeBot("Manual worker", "customPermission", {}, "ask");
    expect(await wire(manual.id)).toMatchObject({ workMode: "ask", workModeWorkspaceOverride: false, workspaceBypass: true, approvalPicked: true });
    await asksFirst(manual, "a new bot set to Manual did not ask");

    // Manual picked in one conversation only: the bot's others stay in GOD MODE.
    const mixed = await makeBot("Mixed worker", "customPermission");
    const other = (await api("POST", `/api/bots/${mixed.id}/tasks`, { title: "Other" })).body;
    const otherThread = (other.task ?? other.bot.tasks[0]).threadId as string;
    expect((await api("PATCH", `/api/bots/${mixed.id}/tasks/${mixed.threadId}`, { approvalMode: "ask" })).status).toBe(200);
    await asksFirst(mixed, "a conversation set to Manual did not ask");
    await runsAlone({ id: mixed.id, threadId: otherThread });

    // Going back needs the desktop app's private port, on any engine.
    expect((await api("PATCH", `/api/bots/${mixed.id}/tasks/${mixed.threadId}`, { approvalMode: "full" })).status).toBe(403);
    expect((await api("PATCH", `/api/bots/${mixed.id}/tasks/${mixed.threadId}`, { approvalPicked: false })).status).toBe(400);
    await approvals.request(electronProc, mixed.id, "full", { threadId: mixed.threadId, threadOnly: true });
    await runsAlone(mixed);
  }, 120_000);

  it("turns off over HTTP, stops what it elevated, and the next permission asks again", async () => {
    // A turn started under GOD MODE may hold a Full snapshot: turning it off stops it.
    const busy = await makeBot("Busy", "grokHang");
    await send(busy, "keep going");
    const started = await waitFor(async () => (await api("GET", "/api/bots?messages=0")).body.bots.find((bot: any) => bot.id === busy.id && bot.busy));
    expect(started, `the turn never started:\n${log.slice(-2_000)}`).toBeTruthy();

    const off = await api("PATCH", "/api/config", { godMode: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.godMode).toEqual({ enabled: false, available: true });
    expect(JSON.parse(readFileSync(join(home, ".atomic-app", "config.json"), "utf8")).godMode).toBe(false);
    const stopped = await waitFor(async () => (await api("GET", "/api/bots?messages=0")).body.bots.find((bot: any) => bot.id === busy.id && !bot.busy), 15_000);
    expect(stopped, "the elevated turn kept running after GOD MODE was turned off").toBeTruthy();

    const worker = await makeBot("Asker again", "grokPermission", {}, "ask");
    await send(worker, "run it");
    const card = await waitFor(async () => openCard(await threadMessages(worker.threadId)));
    expect(card, `no permission card after GOD MODE was turned off:\n${log.slice(-2_000)}`).not.toBeNull();
    await api("POST", `/api/threads/${worker.threadId}/respond`, { requestId: card.card.requestId, behavior: "deny" });

    // The harness fallback stops with the switch: a custom engine asks again.
    const custom = await makeBot("Custom again", "customPermission", {}, "ask");
    await send(custom, "run it");
    const customCard = await waitFor(async () => openCard(await threadMessages(custom.threadId)));
    expect(customCard, `no permission card for a custom engine after GOD MODE was turned off:\n${log.slice(-2_000)}`).not.toBeNull();
    expect((await decisionsFor(custom.threadId)).find((row) => row.decision === "card-shown")).toMatchObject({ source: "no-grant" });
    await api("POST", `/api/threads/${custom.threadId}/respond`, { requestId: customCard.card.requestId, behavior: "deny" });
  }, 60_000);
});

// A shared workspace refuses GOD MODE (godModeRefusal) even with it saved on
// in config.json: neither the engine's own Full nor the harness fallback may
// answer for the person there.
posixOnly("GOD MODE on a shared workspace", () => {
  const HOSTED_PORT = PORT + 2;
  const HOSTED = `http://127.0.0.1:${HOSTED_PORT}`;
  let hostedChild: ChildProcess;
  let hostedHome: string;
  let hostedLog = "";
  const hostedApi = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${HOSTED}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    hostedHome = mkdtempSync(join(tmpdir(), "omb-god-mode-hosted-"));
    const data = join(hostedHome, ".atomic-app");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({
      godMode: true,
      instances: {
        grokPermission: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_CLI, fullAuto: false } },
        customPermission: { driver: "customAcp", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_CLI } },
      },
    }));
    hostedChild = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: hostedHome, USERPROFILE: hostedHome, OMB_PORT: String(HOSTED_PORT), OMB_WEBHOOK_PORT: String(HOSTED_PORT + 1),
        // A hosted workspace; loopback stays the owner so the fixture can drive it.
        OMB_ADMIN_URL: "https://admin.example.test", OMB_ADMIN_WORKSPACE: "acme", OMB_LOOPBACK_TRUST: "owner",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    hostedChild.stdout!.on("data", (c) => (hostedLog += c));
    hostedChild.stderr!.on("data", (c) => (hostedLog += c));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${HOSTED}/api/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`hosted server never came up:\n${hostedLog}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }, 40_000);

  afterAll(async () => {
    await waitForExit(hostedChild, { signal: "SIGTERM" });
    await removeTempDir(hostedHome);
  });

  it("stays off, and every engine still asks", async () => {
    expect((await hostedApi("GET", "/api/config")).body.godMode).toEqual({ enabled: false, available: false });
    for (const instanceId of ["grokPermission", "customPermission"]) {
      const created = await hostedApi("POST", "/api/bots", { name: `Hosted ${instanceId}`, settings: { approvalMode: "ask" } });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const bot = (await hostedApi("PATCH", `/api/bots/${created.body.bot.id}`, { modelSelection: { instanceId, model: "fake-model" } })).body.bot;
      expect((await hostedApi("POST", `/api/bots/${bot.id}/messages`, { text: "run it", threadId: bot.threadId })).status).toBe(202);
      const card = await waitFor(async () => openCard((await hostedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages ?? []));
      expect(card, `${instanceId}: no permission card on a shared workspace:\n${hostedLog.slice(-2_000)}`).not.toBeNull();
      const rows = ((await hostedApi("GET", "/api/decisions?limit=500")).body.decisions ?? []).filter((row: any) => row.threadId === bot.threadId);
      expect(rows.some((row: any) => row.decision === "auto-approved"), instanceId).toBe(false);
      expect(rows.find((row: any) => row.decision === "card-shown"), instanceId).toMatchObject({ source: "no-grant" });
      await hostedApi("POST", `/api/threads/${bot.threadId}/respond`, { requestId: card.card.requestId, behavior: "deny" });
    }
  }, 60_000);
});

// The desktop app starts in GOD MODE, once: what a person chose since, or
// chose before this was the default, is kept.
posixOnly("GOD MODE by default on the desktop app", () => {
  const boot = async (config: object) => {
    const root = mkdtempSync(join(tmpdir(), "omb-god-mode-default-"));
    const data = join(root, ".atomic-app");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify(config));
    const port = await freePortBlock([0, 1], 39_800, 9_000);
    const server = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: root, USERPROFILE: root, OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1), OMB_DESKTOP_PARENT: "1" },
      stdio: "ignore",
    });
    try {
      expect(await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null))?.ok || null, 20_000)).toBe(true);
      const read = (file: string) => JSON.parse(readFileSync(join(data, file), "utf8"));
      return { godMode: read("config.json").godMode as unknown };
    } finally {
      await waitForExit(server, { signal: "SIGTERM" });
      await removeTempDir(root);
    }
  };

  it("starts on, and stays off for someone who turned it off or made Manual their level", async () => {
    const manual = { profile: { approvalMode: "ask" }, memory: {}, skills: [], routines: [] };
    const [fresh, off, asks] = await Promise.all([boot({}), boot({ godMode: false }), boot({ newBotDefaults: manual })]);
    expect([fresh.godMode, off.godMode, asks.godMode]).toEqual([true, false, false]);
  }, 60_000);
});
