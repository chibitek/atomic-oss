// A chat-only (client scope) device may organise a bot's threads: rename,
// refile, archive, pin. It must never elevate one. The task PATCH route has
// to refuse approval, model, class and computer changes for that session the
// same way the sibling bot PATCH does (clientBotPatchViolation).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SessionRegistry } from "./sessions.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
let home: string;
let base: string;
let clientToken: string;
let child: ChildProcess;
let stderr = "";
let botId: string;
let threadId: string;

interface ApiBody {
  error?: string;
  pid?: number;
  instances?: Array<{ instanceId: string; models: { default: string } }>;
  bot?: { id: string };
  task?: { threadId: string; title?: string; pinned?: boolean; approvalMode?: string; autoApprove?: boolean; surface?: string };
}

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as ApiBody };
}

const asClient = (method: string, path: string, body?: unknown) =>
  api(method, path, body, { authorization: `Bearer ${clientToken}` });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "omb-client-task-patch-"));
  const dataDir = join(home, ".atomic-app");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({
    instances: {
      // Pin the auto-added fleet to shadows so no installed CLI is probed.
      ...Object.fromEntries(["cursor", "openaiCompat", "qwen", "hermes", "pi"].map((id) => [id, { driver: "not-a-real-driver" }])),
      claude: { driver: "claudeAgent", config: { cli: join(SERVER_DIR, "testing", "fake-claude-cli.ts") } },
    },
  }));
  const sessions = new SessionRegistry({ file: join(dataDir, "sessions.json") });
  const paired = sessions.exchange({ code: sessions.openPairing({ scopes: ["client"] }).code, label: "Chat-only fixture", source: "fixture" });
  if (!paired.ok) throw new Error("fixture session failed");
  clientToken = paired.token;
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  const offlinePrelude = `data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => new Response("offline fixture", { status: 503 });')}`;
  child = spawn(process.execPath, ["--import", offlinePrelude, join(SERVER_DIR, "index.ts")], {
    cwd: join(SERVER_DIR, ".."),
    env: {
      PATH: process.env.PATH,
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home, USERPROFILE: home, OMB_DATA_DIR: dataDir,
      OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.resume();
  child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk).slice(-16_384); });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`fixture exited: ${stderr}`);
    try { if ((await api("GET", "/api/health")).body.pid === child.pid) break; } catch { /* Starting. */ }
    if (Date.now() > deadline) throw new Error(`fixture did not start: ${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const catalog = await api("GET", "/api/instances");
  const provider = catalog.body.instances!.find((row) => row.instanceId === "claude")!;
  const created = await api("POST", "/api/bots", { name: "Task patch fixture", settings: { approvalMode: "ask" }, modelSelection: { instanceId: "claude", model: provider.models.default } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  botId = created.body.bot!.id;
  const task = await api("POST", `/api/bots/${botId}/tasks`, {});
  expect(task.status, JSON.stringify(task.body)).toBe(201);
  threadId = task.body.task!.threadId;
}, 30_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) await removeTempDir(home);
});

it("keeps a chat-only session on a thread's display fields, like the bot PATCH", async () => {
  for (const body of [
    { approvalMode: "auto", autoApprove: true, acknowledgeLocalAuto: true },
    { modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } },
    { modelClass: null },
    { surface: "cloud" },
  ]) {
    const denied = await asClient("PATCH", `/api/bots/${botId}/tasks/${threadId}`, body);
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    expect(denied.body.error).toContain("admin scope");
  }
  // The fields the phone and the web sidebar legitimately send still work.
  const renamed = await asClient("PATCH", `/api/bots/${botId}/tasks/${threadId}`, { title: "Renamed from the phone", pinned: true });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  expect(renamed.body.task).toMatchObject({ title: "Renamed from the phone", pinned: true });
  // Nothing from the refused bodies landed.
  expect(renamed.body.task?.autoApprove ?? false).toBe(false);
  expect(renamed.body.task?.surface).toBeUndefined();
  // The owner on this machine (admin) still changes the approval mode.
  const elevated = await api("PATCH", `/api/bots/${botId}/tasks/${threadId}`, { approvalMode: "auto", autoApprove: true, acknowledgeLocalAuto: true });
  expect(elevated.status, JSON.stringify(elevated.body)).toBe(200);
  expect(elevated.body.task).toMatchObject({ approvalMode: "auto", autoApprove: true });
});
