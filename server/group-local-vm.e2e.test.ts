import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { writeFileAtomic } from "./atomic.ts";
import { freePortBlock } from "./testing/ports.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let child: ChildProcess;
let fixtureHome = "";
let base = "";
let stateFile = "";
let dumpFile = "";
let finishFile = "";
let cuaDescriptor = "";
let stderr = "";
let boxServer: Server;
let boxRow: { id: string; name: string; state: string } | null = null;
let allowBoxCreation = false;
const boxCalls: Array<{ method: string; path: string }> = [];
const boxPrompts: Array<Record<string, unknown>> = [];
const vmState = (state: Record<string, unknown> = {}) => writeFileAtomic(stateFile, JSON.stringify(state));
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await r.json() as any;
  expect(r.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
  return result;
};
async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${stderr}`);
    await new Promise(r => setTimeout(r, 40));
  }
}
// The fake writes its dump in one go, but a poll can still land between the
// open and the close of that write and read a truncated file — macOS CI hit
// "Unexpected end of JSON input" here. A partial file is "not yet", not a
// failure: parse errors fall through to the next poll.
const dump = () => until(() => {
  if (!existsSync(dumpFile)) return null;
  try { return JSON.parse(readFileSync(dumpFile, "utf8")); } catch { return null; }
}, Boolean);
const idle = (botId: string) => until(() => api("GET", "/api/bots?messages=0"), s => !s.bots.find((b: any) => b.id === botId)?.busy);
const computer = (d: any) => d.mcpConfig.mcpServers.computer;
const gate = (c: any) => fetch(c.env.OMB_CONTROL_URL, { headers: { authorization: `Bearer ${c.env.OMB_CONTROL_TOKEN}` } });

beforeAll(async () => {
  fixtureHome = mkdtempSync(join(tmpdir(), "omb-group-vm-"));
  stateFile = join(fixtureHome, "vm.json");
  dumpFile = join(fixtureHome, "dump.json");
  finishFile = join(fixtureHome, "finish");
  cuaDescriptor = join(fixtureHome, "user-data", "cua-connection.json");
  vmState();
  const data = join(fixtureHome, "data");
  const ui = join(fixtureHome, "static");
  mkdirSync(data); mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<title>Isolated VM routing</title>");
  writeFileSync(join(ui, "assets", "test.css"), "body{}");
  boxServer = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://box.fixture").pathname;
    boxCalls.push({ method: req.method ?? "GET", path });
    res.setHeader("content-type", "application/json");
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (path === "/boxes" && req.method === "POST") {
      if (!allowBoxCreation) { res.statusCode = 409; return res.end(JSON.stringify({ error: "Unexpected Box creation in routing fixture" })); }
      boxRow = { id: "bx_23456789", name: body.name ?? "fixture-new-box", state: "idle" };
      return res.end(JSON.stringify({ box: boxRow }));
    }
    if (path === "/boxes") return res.end(JSON.stringify({ boxes: boxRow ? [boxRow] : [] }));
    if (/^\/boxes\/bx_[^/]+$/.test(path)) {
      if (!boxRow) res.statusCode = 404;
      else if (req.method === "PATCH" && body.name) boxRow.name = body.name;
      return res.end(JSON.stringify(boxRow ? { box: boxRow } : { error: "missing" }));
    }
    if (path.endsWith("/desktop")) return res.end(JSON.stringify({ desktopUrl: "https://desktop.fixture.invalid/" }));
    if (path.endsWith("/resume") && boxRow) { boxRow.state = "idle"; return res.end("{}"); }
    if (path.endsWith("/prompt") && req.method === "POST") {
      boxPrompts.push(body);
      return res.end(JSON.stringify({ promptRun: { id: "fixture-prompt" } }));
    }
    if (path.includes("/prompts/")) return res.end(JSON.stringify({ promptRun: { status: "finished", result: "Cloud fixture completed" } }));
    return res.end("{}");
  });
  await new Promise<void>(resolve => boxServer.listen(0, "127.0.0.1", resolve));
  const boxPort = (boxServer.address() as { port: number }).port;
  writeFileSync(join(data, "config.json"), JSON.stringify({ instances: { claude: {
    driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") },
    environment: { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_SLOW_FINISH_GATE: finishFile },
  }, computer: { driver: "boxAgent", config: { pollMs: 10 } } } }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", pathToFileURL(join(ROOT, "server/testing/group-local-vm-hooks.mjs")).href, join(ROOT, "server/index.ts")], {
    cwd: ROOT, env: {
      PATH: dirname(process.execPath), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: fixtureHome, USERPROFILE: fixtureHome, OMB_DATA_DIR: data,
      APPDATA: join(fixtureHome, "appdata"), LOCALAPPDATA: join(fixtureHome, "localappdata"),
      TEMP: fixtureHome, TMP: fixtureHome, TMPDIR: fixtureHome,
      OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1), OMB_STATIC_DIR: ui, OMB_TEST_VM_STATE: stateFile,
      OMB_BOX_API: `http://127.0.0.1:${boxPort}`,
      OMB_USER_DATA: join(fixtureHome, "user-data"),
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", () => {});
  child.stderr!.on("data", c => { stderr += c; });
  await until(async () => {
    if (child.exitCode !== null) throw new Error(stderr);
    try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
  }, Boolean);
});
afterAll(async () => {
  if (stateFile) vmState();
  if (finishFile) writeFileSync(finishFile, "finish");
  await waitForExit(child, { signal: "SIGTERM" });
  if (boxServer) await new Promise<void>(resolve => boxServer.close(() => resolve()));
  if (fixtureHome) await removeTempDir(fixtureHome);
});
const rooms: string[] = [];
afterEach(async () => {
  vmState();
  writeFileSync(finishFile, "finish");
  for (const id of rooms.splice(0)) await stop(id);
});
async function room() {
  vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
  const bots = [];
  for (const name of ["VM lead", "VM worker"]) {
    const { bot } = await api("POST", "/api/bots", { name });
    await api("PATCH", `/api/bots/${bot.id}`, { computer: "vm" });
    bots.push(bot);
  }
  const { group } = await api("POST", "/api/groups", { name: "Fixture VM room", memberIds: bots.map(b => b.id),
    setup: { bulletin: "", defaultResponder: { kind: "member", botId: bots[0].id } } });
  rooms.push(group.id);
  return { bots, group };
}
const send = (id: string) => api("POST", `/api/groups/${id}/messages`, { text: "Reply once." });
const stop = (id: string) => api("POST", `/api/groups/${id}/interrupt`, {});

describe("Group Local VM ownership on the real isolated server", () => {
  it.each(["wake", "removed", "missing-auto"])("chat selection starts or provisions a configured cloud computer (%s) only after selecting it", async state => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot } = await api("POST", "/api/bots", { name: "Chat cloud selection" });
    try {
      await api("PUT", "/api/config", { box: { token: "box_fixture" } });
      await api("PATCH", `/api/bots/${bot.id}`, { computer: state === "missing-auto" ? "browser" : "vm", browser: false });
      const environmentId = readFileSync(join(fixtureHome, "data", "environment-id"), "utf8").trim();
      const scope = createHash("sha256").update(environmentId).digest("hex").slice(0, 12);
      const prefix = bot.id.slice(0, 8).replace(/[^a-z0-9]/g, "");
      const suffix = createHash("sha256").update(bot.id).digest("hex").slice(0, 6);
      boxRow = { id: "bx_23456789", name: `ogb-${scope}-${prefix}-${suffix}`, state: "archived" };
      allowBoxCreation = true;
      if (state === "missing-auto") { boxRow = null; vmState({ failed: true }); }
      boxCalls.length = 0; boxPrompts.length = 0;
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Open Chrome on the cloud VM" });
      const before: any = await dump();
      if (computer(before)) expect((await gate(computer(before))).status).toBe(200);
      const token = before.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
      const options = await (await fetch(base + "/api/internal/computer/select", { headers: { authorization: `Bearer ${token}` } })).json() as any;
      expect(options.options.find((option: any) => option.surface === "cloud")).toMatchObject({ available: true, ready: false,
        canStart: state !== "missing-auto", canCreate: state === "missing-auto" });
      expect(boxCalls.every(call => call.method === "GET")).toBe(true);
      const result = await fetch(base + "/api/internal/computer/select", { method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ surface: state === "missing-auto" ? "auto" : "cloud" }) });
      expect(await result.json()).toMatchObject({ status: "pending", surface: "cloud" });
      if (computer(before)) expect((await gate(computer(before))).status).toBe(401);
      expect((await fetch(base + "/api/internal/computer/select", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
      expect(boxCalls.every(call => call.method === "GET")).toBe(true);
      if (state === "removed") boxRow = null;
      writeFileSync(finishFile, "finish");
      await until(() => api("GET", "/api/bots?messages=30"), result => {
        const saved = result.bots.find((b: any) => b.id === bot.id);
        return !saved.busy && boxPrompts.length === 1;
      });
      expect(boxCalls.filter(call => call.method === "POST" && call.path === "/boxes")).toHaveLength(state === "wake" ? 0 : 1);
      expect(boxCalls.some(call => call.path.endsWith("/resume"))).toBe(state === "wake");
      expect(boxPrompts[0]).toMatchObject({ model: "claude-fable-5" });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Inspect the current page on the same cloud VM" });
      await until(async () => boxPrompts.length === 2 && !(await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === bot.id).busy, Boolean);
      expect(boxCalls.filter(call => call.method === "POST" && call.path === "/boxes")).toHaveLength(state === "wake" ? 0 : 1);
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
      boxRow = null;
      allowBoxCreation = false;
      await api("DELETE", `/api/bots/${bot.id}`);
      await api("PUT", "/api/config", { box: { token: "" } });
    }
  });

  it("lets a chat tool select Auto, replaces tools after completion, and continues the same user message", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot } = await api("POST", "/api/bots", { name: "Chat selects computer" });
    try {
      await api("PUT", "/api/config", { box: { token: "box_fixture" } });
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "browser", browser: false });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Open Chrome on an available VM and inspect its page title" });
      const before: any = await dump();
      expect(computer(before)).toBeUndefined();
      const token = before.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
      const call = (method: string, body?: unknown) => fetch(base + "/api/internal/computer/select", { method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const available = await (await call("GET")).json() as any;
      expect(available.canSelect).toBe(true);
      expect(available.options).toContainEqual(expect.objectContaining({ surface: "vm", available: true }));
      expect(available.options).toContainEqual(expect.objectContaining({ surface: "cloud", ready: false, canCreate: true }));
      expect(await (await call("POST", { surface: "auto" })).json()).toMatchObject({ status: "pending", surface: "vm" });
      expect((await call("POST", { surface: "cloud" })).status).toBe(409);
      rmSync(dumpFile, { force: true });
      writeFileSync(finishFile, "finish");
      const after: any = await dump();
      expect(computer(after)).toBeTruthy();
      expect(after.systemPrompt).toContain("Local VM");
      expect(after.systemPrompt).toContain("After reconnecting, you may select another available surface");
      await idle(bot.id);
      const state = await api("GET", "/api/bots?messages=30");
      const saved = state.bots.find((b: any) => b.id === bot.id);
      expect(saved.tasks.find((task: any) => task.threadId === bot.threadId).surface).toBe("vm");
      // the model picked the VM: the pin is the machine's record, not the
      // person's, so a Works on change sweeps it rather than the thread
      // staying stuck on the machine's choice
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "local", approvalMode: "ask" });
      const swept = (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === bot.id);
      expect(swept.tasks.find((task: any) => task.threadId === bot.threadId).surface).toBeUndefined();
      expect(saved.messages.filter((message: any) => message.role === "user" && message.kind === "text")).toHaveLength(1);
      expect((await call("GET")).status).toBe(401);
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
      await api("DELETE", `/api/bots/${bot.id}`);
      await api("PUT", "/api/config", { box: { token: "" } });
    }
  });

  it("allows another selection after reconnecting without duplicating the user request", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const nextGate = join(fixtureHome, "second-switch-finish");
    rmSync(nextGate, { force: true });
    const { bot } = await api("POST", "/api/bots", { name: "Successive computer selections" });
    const gatePath = join(fixtureHome, "selected-finish-gate");
    const wrapper = join(fixtureHome, "switch-cli.mjs");
    writeFileSync(wrapper, `#!${process.execPath}\nimport { readFileSync } from 'node:fs';\nprocess.env.FAKE_CLAUDE_SLOW_FINISH_GATE = readFileSync(${JSON.stringify(gatePath)}, 'utf8');\nawait import(${JSON.stringify(pathToFileURL(join(ROOT, "server/testing/fake-claude-cli.ts")).href)});\n`, { mode: 0o755 });
    const configureGate = (path: string) => writeFileSync(gatePath, path);
    const select = (token: string, surface?: string) => fetch(base + "/api/internal/computer/select", {
      method: surface ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(surface ? { body: JSON.stringify({ surface }) } : {}),
    });
    try {
      await api("PUT", "/api/config", { box: { token: "box_fixture" } });
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "browser", browser: false });
      configureGate(finishFile);
      await api("PATCH", "/api/instances/claude", { cli: wrapper });
      const text = "Inspect the page, then continue on another available computer if needed.";
      await api("POST", `/api/bots/${bot.id}/messages`, { text });
      const before = await dump() as { mcpConfig: { mcpServers: { agents: { env: { OMB_COMMS_TOKEN: string } } } } };
      const token = before.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
      expect(await (await select(token, "vm")).json()).toMatchObject({ status: "pending", surface: "vm" });
      configureGate(nextGate);
      rmSync(dumpFile, { force: true }); writeFileSync(finishFile, "finish");
      const after = await dump() as typeof before;
      const nextToken = after.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
      expect(nextToken).not.toBe(token);
      expect((await select(token)).status).toBe(401);
      expect(await (await select(nextToken)).json()).toMatchObject({ canSelect: true, current: "vm" });
      expect(await (await select(nextToken, "auto")).json()).toMatchObject({ status: "ready", surface: "vm" });
      expect((await gate(computer(after))).status).toBe(200);
      boxRow = null; allowBoxCreation = true; boxPrompts.length = 0;
      expect(await (await select(nextToken, "cloud")).json()).toMatchObject({ status: "pending", surface: "cloud" });
      expect((await gate(computer(after))).status).toBe(401);
      writeFileSync(nextGate, "finish");
      await until(async () => boxPrompts.length === 1 && !(await api("GET", "/api/bots?messages=0")).bots.find((b: { id: string; busy: boolean }) => b.id === bot.id).busy, Boolean);
      expect(String(boxPrompts[0].prompt)).toContain(
        `The computer selection is now the cloud computer. Continue the user's original request using the tools mounted for this turn; verify the result before claiming success.\n\n${text}`);
      const transcript = await api("GET", `/api/threads/${bot.threadId}/messages?limit=50`);
      expect(transcript.messages.filter((m: { role: string; kind: string }) => m.role === "user" && m.kind === "text")).toHaveLength(1);
    } finally {
      writeFileSync(nextGate, "finish"); writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
      boxRow = null; allowBoxCreation = false;
      await api("DELETE", `/api/bots/${bot.id}`);
      await api("PATCH", "/api/instances/claude", { cli: join(ROOT, "server/testing/fake-claude-cli.ts") });
      await api("PUT", "/api/config", { box: { token: "" } });
    }
  });

  it.each(["stop", "failure", "off", "manual-selection", "new-request"])("does not continue a computer selection after %s", async failure => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot } = await api("POST", "/api/bots", { name: `Computer selection ${failure}` });
    try {
      await api("PATCH", `/api/bots/${bot.id}`, { computer: failure === "off" ? "off" : "browser", browser: false });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Open Chrome on the VM" });
      const sent: any = await dump();
      const token = sent.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
      const selected = await fetch(base + "/api/internal/computer/select", { method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ surface: "vm" }) });
      expect(selected.status).toBe(failure === "off" ? 403 : 200);
      rmSync(dumpFile, { force: true });
      if (failure === "failure") process.kill(sent.pid, "SIGKILL");
      else if (failure === "manual-selection") {
        const changing = await fetch(base + `/api/bots/${bot.id}/tasks/${bot.threadId}`, { method: "PATCH",
          headers: { "content-type": "application/json" }, body: JSON.stringify({ surface: "browser" }) });
        expect(changing.status).toBe(409);
        await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
        await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { surface: "browser" });
      } else if (failure === "new-request") {
        const text = "Forget the VM request. Just answer this new question.";
        const queued = await api("POST", `/api/bots/${bot.id}/messages`, { text });
        expect(queued.queued).toBe(true);
        writeFileSync(finishFile, "finish");
        const next: any = await dump();
        expect(computer(next)).toBeUndefined();
        expect(next.mcpConfig.mcpServers.agents.env.OMB_THREAD_ID).toBe(bot.threadId);
        expect(next.prompt.message.content).toContain(text);
        expect(next.prompt.message.content).not.toContain("The computer selection is now");
      } else await api("POST", `/api/bots/${bot.id}/interrupt`, {});
      await idle(bot.id);
      if (failure !== "new-request") expect(existsSync(dumpFile)).toBe(false);
      const state = await api("GET", "/api/bots?messages=0");
      expect(state.bots.find((b: any) => b.id === bot.id).tasks[0].surface).toBe(failure === "manual-selection" ? "browser" : undefined);
      if (failure === "new-request") {
        const transcript = await api("GET", `/api/threads/${bot.threadId}/messages?limit=50`);
        expect(transcript.messages.filter((message: any) => message.role === "user" && message.kind === "text")
          .map((message: any) => message.text)).toEqual(["Open Chrome on the VM", "Forget the VM request. Just answer this new question."]);
        expect(state.botQueuedMessages[bot.threadId]).toBeUndefined();
      }
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
      await api("DELETE", `/api/bots/${bot.id}`);
    }
  });

  it("runs successive direct tasks on their pinned Local VM despite a Cloud profile default", async () => {
    vmState();
    const { bot } = await api("POST", "/api/bots", { name: "Pinned Local VM" });
    try {
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", browser: false });
      for (const text of ["Open Chrome on the Local VM", "Inspect the page title on the same Local VM"]) {
        const { task } = await api("POST", `/api/bots/${bot.id}/tasks`, {});
        await api("PATCH", `/api/bots/${bot.id}/tasks/${task.threadId}`, { surface: "vm" });
        rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
        await api("POST", `/api/bots/${bot.id}/messages`, { text, threadId: task.threadId });
        const sent = await dump() as { systemPrompt: string };
        expect(sent.systemPrompt).toContain("Local VM");
        expect(sent.systemPrompt).not.toContain("You can act on the user's computer");
        const c = computer(sent);
        expect(c).toBeTruthy();
        expect(c.args.some((arg: string) => arg.includes("container-mcp"))).toBe(true);
        expect((await gate(c)).status).toBe(200);
        expect((await api("GET", `/api/bots/${bot.id}/computer?threadId=${task.threadId}`)).surface).toBe("vm");
        writeFileSync(finishFile, "finish");
        await until(() => api("GET", "/api/bots?messages=0"), state => !state.bots.find((b: any) => b.id === bot.id)?.tasks.find((t: any) => t.threadId === task.threadId)?.busy);
        expect((await gate(c)).status).toBe(401);
      }
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {});
      await idle(bot.id);
      await api("DELETE", `/api/bots/${bot.id}`);
    }
  });

  // Linux accepts only its own validated runtime descriptor, which a fixture
  // cannot forge; the macOS and Windows descriptor is a plain file.
  it.skipIf(process.platform === "linux")("mounts a channel speaker's own This computer destination behind the control gate", async () => {
    const { bots, group } = await room();
    mkdirSync(dirname(cuaDescriptor), { recursive: true });
    writeFileSync(cuaDescriptor, JSON.stringify({ mode: "embedded", socketPath: "/fixture/cua.sock", mcpCommand: "/fixture/cua-driver", mcpArgs: ["mcp"], mcpEnv: {} }));
    try {
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "local", approvalMode: "ask" });
      await send(group.id);
      const sent = await dump() as { systemPrompt: string };
      const c = computer(sent);
      expect(c).toBeTruthy();
      expect(c.env.OMB_CUA_COMMAND).toBe("/fixture/cua-driver");
      expect(c.args.some((arg: string) => arg.includes("container-mcp"))).toBe(false);
      expect(sent.systemPrompt).toContain("You can act on the user's computer");
      expect(sent.systemPrompt).toContain("tell them it is on this computer");
      expect((await gate(c)).status).toBe(200);
      writeFileSync(finishFile, "finish");
      await idle(bots[0].id);
      expect((await gate(c)).status).toBe(401);
      expect(JSON.stringify(await api("GET", "/api/bots?messages=30"))).not.toContain("not available in channels yet");
    } finally {
      rmSync(cuaDescriptor, { force: true });
    }
  });

  it("says why This computer cannot mount in a channel instead of dispatching without the promised tools", async () => {
    const { bots, group } = await room();
    await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "local", approvalMode: "ask" });
    await send(group.id);
    await until(() => api("GET", "/api/bots?messages=30"), state => JSON.stringify(state).includes("CUA Driver is not ready for this computer"));
    await idle(bots[0].id);
    expect(existsSync(dumpFile)).toBe(false);
  });

  it.skipIf(process.platform === "linux")("carries the recorded macOS permission failure into the failed turn", async () => {
    const { bots, group } = await room();
    const reason = "embedded host failed: Screen Recording required; grant access in System Settings and restart Atomic";
    mkdirSync(dirname(cuaDescriptor), { recursive: true });
    writeFileSync(cuaDescriptor, JSON.stringify({ mode: "unavailable", reason }), { mode: 0o600 });
    try {
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "local", approvalMode: "ask" });
      await send(group.id);
      const state = await until(() => api("GET", "/api/bots?messages=30"),
        value => JSON.stringify(value).includes(reason));
      if (process.platform === "darwin") expect(JSON.stringify(state)).toContain("Relaunch Atomic after granting the missing macOS permission");
      await idle(bots[0].id);
      expect(existsSync(dumpFile)).toBe(false);
    } finally {
      rmSync(cuaDescriptor, { force: true });
    }
  });

  it("runs a channel speaker's own Cloud destination on its Box, waking it first", async () => {
    const { bots, group } = await room();
    try {
      await api("PUT", "/api/config", { box: { token: "box_fixture" } });
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "cloud" });
      const environmentId = readFileSync(join(fixtureHome, "data", "environment-id"), "utf8").trim();
      const scope = createHash("sha256").update(environmentId).digest("hex").slice(0, 12);
      const prefix = bots[0].id.slice(0, 8).replace(/[^a-z0-9]/g, "");
      const suffix = createHash("sha256").update(bots[0].id).digest("hex").slice(0, 6);
      boxRow = { id: "bx_23456789", name: `ogb-${scope}-${prefix}-${suffix}`, state: "archived" };
      boxCalls.length = 0; boxPrompts.length = 0;
      await send(group.id);
      await until(async () => boxPrompts.length === 1 && !(await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === bots[0].id).busy, Boolean);
      expect(boxCalls.some(call => call.path.endsWith("/resume"))).toBe(true);
      expect(boxCalls.filter(call => call.method === "POST" && call.path === "/boxes")).toHaveLength(0);
      expect(JSON.stringify(await api("GET", "/api/bots?messages=30"))).not.toContain("not available in channels yet");
      // The Box is given back: the same speaker can take the room again.
      await send(group.id);
      await until(async () => boxPrompts.length === 2 && !(await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === bots[0].id).busy, Boolean);
    } finally {
      boxRow = null;
      await stop(group.id);
      await idle(bots[0].id);
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "vm" });
      await api("PUT", "/api/config", { box: { token: "" } });
    }
  });

  it("releases a failed readiness claim so the bot and room can run again", async () => {
    const { bots, group } = await room();
    vmState({ failed: true });
    await send(group.id);
    await until(() => api("GET", "/api/bots?messages=30"), r => JSON.stringify(r).includes("fixture desktop unavailable"));
    await idle(bots[0].id);
    vmState();
    await send(group.id);
    const c = computer(await dump());
    expect((await gate(c)).status).toBe(200);
    await stop(group.id); await idle(bots[0].id);
  });
  it("does not dispatch after Stop during readiness and releases the old lease", async () => {
    const { bots, group } = await room();
    vmState({ blocked: true }); rmSync(stateFile + ".entered", { force: true });
    await send(group.id);
    await until(() => existsSync(stateFile + ".entered"), Boolean);
    await stop(group.id);
    vmState();
    await idle(bots[0].id);
    expect(existsSync(dumpFile)).toBe(false);
    await send(group.id);
    expect(computer(await dump())).toBeTruthy();
    await stop(group.id); await idle(bots[0].id);
  });
  it("revokes the previous member and rejects cross-bot control after a shared desktop handoff", async () => {
    const { bots, group } = await room();
    await send(group.id);
    const first = computer(await dump());
    expect((await gate(first)).status).toBe(200);
    writeFileSync(finishFile, "finish"); await idle(bots[0].id);
    expect((await gate(first)).status).toBe(401);
    rmSync(finishFile, { force: true }); rmSync(dumpFile, { force: true });
    await api("PATCH", `/api/groups/${group.id}`, { defaultResponder: { kind: "member", botId: bots[1].id } });
    await send(group.id);
    const second = computer(await dump());
    expect(second.args).toEqual(first.args);
    expect((await gate(second)).status).toBe(200);
    expect((await gate(first)).status).toBe(401);
    const impersonation = await fetch(second.env.OMB_CONTROL_URL.replace(bots[1].id, bots[0].id), {
      headers: { authorization: `Bearer ${second.env.OMB_CONTROL_TOKEN}` },
    });
    expect(impersonation.status).toBe(403);
    await stop(group.id); await idle(bots[1].id);
  });
  it("denies computer access when an otherwise active speaker's lease expires", async () => {
    const { bots, group } = await room();
    await send(group.id);
    const c = computer(await dump());
    expect((await gate(c)).status).toBe(200);
    vmState({ clockOffset: 31 * 60_000 });
    expect((await gate(c)).status).toBe(401);
    await stop(group.id); await idle(bots[0].id); vmState();
  });

  it("starts a room speaker's turn while another bot holds the Local VM, and claims it on the first screen call", async () => {
    // Room turns mount the speaker's VM lazily like direct turns: the
    // dispatch never waits for the desktop, and the first screen call is the
    // one that queues behind the holder.
    const { bots, group } = await room();
    const { bot: holder } = await api("POST", "/api/bots", { name: "Room VM holder" });
    try {
      await api("PATCH", `/api/bots/${holder.id}`, { computer: "vm" });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Hold the VM" });
      const holderComputer = computer(await dump());
      expect(await (await gate(holderComputer)).json()).toEqual({ held: false, helpOpen: false });
      rmSync(dumpFile, { force: true });
      await send(group.id);
      const speakerComputer = computer(await dump());
      expect(speakerComputer).toBeTruthy();
      expect(await (await gate(speakerComputer)).json()).toMatchObject({ held: true, pending: true,
        blockedReason: expect.stringMatching(/^Another thread is using this computer/) });
      await until(async () => JSON.stringify((await api("GET", "/api/bots?messages=30")).groups.find((g: any) => g.id === group.id)),
        (text) => text.includes("Waiting for its turn on this computer"));
      await api("POST", `/api/bots/${holder.id}/interrupt`, {}); await idle(holder.id);
      await until(async () => (await (await gate(speakerComputer)).json() as any).held, (held) => held === false);
    } finally {
      await stop(group.id); await idle(bots[0].id);
      await api("POST", `/api/bots/${holder.id}/interrupt`, {}); await idle(holder.id);
      await api("DELETE", `/api/bots/${holder.id}`);
    }
  });

  it("runs a screen-less Auto turn to completion while another thread holds the Local VM (issue #1361 AC1)", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: holder } = await api("POST", "/api/bots", { name: "VM holder" });
    const { bot: auto } = await api("POST", "/api/bots", { name: "Screen-less Auto" });
    try {
      await api("PATCH", `/api/bots/${holder.id}`, { computer: "vm" });
      await api("PATCH", `/api/bots/${auto.id}`, { browser: false });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Hold the VM" });
      await until(async () => (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === holder.id)?.busy, Boolean);
      // The dump file is shared with the holder's fake CLI. Consume the
      // holder's dump and remove it, so the assertion below can only pass
      // on the Auto turn's own mount, never the holder's leftover file.
      await dump();
      rmSync(dumpFile, { force: true });
      // The Auto attach mounts the computer MCP without claiming the VM, so
      // this dispatch must not block behind the holder's eager claim.
      await api("POST", `/api/bots/${auto.id}/messages`, { text: "No screen work today" });
      expect(computer(await dump())).toBeTruthy();
      await until(async () => (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === auto.id)?.busy, Boolean);
      writeFileSync(finishFile, "finish");
      await idle(auto.id); await idle(holder.id);
      const state = await api("GET", "/api/bots?messages=30");
      const activities = (botId: string) => (state.bots.find((b: any) => b.id === botId)?.messages ?? [])
        .filter((m: any) => m.kind === "activity")
        .map((m: any) => m.tool?.name ?? "");
      expect(activities(auto.id).join("|")).not.toContain("Waiting for its turn");
      expect(activities(holder.id).join("|")).not.toContain("Waiting for its turn");
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${auto.id}/interrupt`, {}); await api("POST", `/api/bots/${holder.id}/interrupt`, {});
      await idle(auto.id); await idle(holder.id);
      await api("DELETE", `/api/bots/${auto.id}`); await api("DELETE", `/api/bots/${holder.id}`);
    }
  });

  it("claims a lazily attached Auto VM on the first screen call and proceeds on release (issue #1361 AC2)", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: auto } = await api("POST", "/api/bots", { name: "Steering Auto" });
    const { bot: holder } = await api("POST", "/api/bots", { name: "VM holder" });
    try {
      await api("PATCH", `/api/bots/${auto.id}`, { browser: false });
      await api("PATCH", `/api/bots/${holder.id}`, { computer: "vm" });
      await api("POST", `/api/bots/${auto.id}/messages`, { text: "Take a screenshot when free" });
      const autoComputer = computer(await dump());
      expect(autoComputer).toBeTruthy();
      rmSync(dumpFile, { force: true });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Hold the VM" });
      // busy flips before setup claims the VM, so it is not a contention
      // signal. Each fake CLI dumps once, on its first prompt, after the
      // eager claim and mount: the fresh dump is the lease-held sync point.
      const holderComputer = computer(await dump());
      expect(holderComputer).toBeTruthy();
      expect((await gate(holderComputer)).status).toBe(200);
      // First screen tools/call: the gate fires the deferred claim, answers
      // with the contention text, and the existing wait activity appears.
      const first = await (await gate(autoComputer)).json();
      expect(first).toMatchObject({ held: true, helpOpen: false,
        blockedReason: "Another thread is using this computer. This call was not performed. Pause computer work until that thread finishes, then take a fresh screenshot before acting." });
      await until(async () => {
 const state = await api("GET", "/api/bots?messages=30");
        return (state.bots.find((b: any) => b.id === auto.id)?.messages ?? [])
          .some((m: any) => m.kind === "activity" && String(m.tool?.name ?? "").startsWith("Waiting for its turn on this computer"));
      }, Boolean);
      // Releasing the holder lets the waiting claim land; the next poll passes.
      await api("POST", `/api/bots/${holder.id}/interrupt`, {}); await idle(holder.id);
      await until(async () => {
        const state = await api("GET", "/api/bots?messages=30");
        return (state.bots.find((b: any) => b.id === auto.id)?.messages ?? [])
          .some((m: any) => m.kind === "activity" && String(m.tool?.name ?? "").startsWith("Computer free"));
      }, Boolean);
      expect(await (await gate(autoComputer)).json()).toEqual({ held: false, helpOpen: false });
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${auto.id}/interrupt`, {}); await api("POST", `/api/bots/${holder.id}/interrupt`, {});
      await idle(auto.id); await idle(holder.id);
      await api("DELETE", `/api/bots/${auto.id}`); await api("DELETE", `/api/bots/${holder.id}`);
    }
  });

  it("ends the turn with a terminal error after a rejected lazy claim (issues #1361 F1, #1369)", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    // General's Chief, which files the team's incidents, is the built-in Chibi.
    const chief = (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.builtin === "chibi");
    const { bot: auto } = await api("POST", "/api/bots", { name: "Rejected claim Auto" });
    try {
      await api("PATCH", `/api/bots/${auto.id}`, { browser: false });
      await api("POST", `/api/bots/${auto.id}/messages`, { text: "Use the VM when it is ready" });
      const autoComputer = computer(await dump());
      expect(autoComputer).toBeTruthy();
      // The VM dies between dispatch and the first screen call: the fired
      // claim rejects inside readyLocalVmForTurn — after bindTurnComputer
      // already left a turn-computer entry behind.
      vmState({ failed: true });
      const refused = { held: true, helpOpen: false,
        blockedReason: expect.stringMatching(/^This turn could not claim the Local VM \(.+\)\. This call was not performed\. Do not retry computer work in this turn/) };
      const first = await (await gate(autoComputer)).json() as any;
      expect(first).toEqual(refused);
      // Honest about why. The contention text would send the model into a
      // screenshot loop waiting on a "thread" that does not exist.
      expect(first.blockedReason).not.toContain("Another thread");
      // Issue #1369: the rejection is terminal, not an open-ended pause.
      // The thread gets one computer-unavailable error and the turn ends,
      // so it can never sit busy behind a gate that only refuses.
      await until(async () => {
        const state = await api("GET", "/api/bots?messages=30");
        return (state.bots.find((b: any) => b.id === auto.id)?.messages ?? [])
          .some((m: any) => m.kind === "activity" &&
            String(m.tool?.name ?? "").startsWith("error: computer unavailable — the Local VM could not be claimed for this turn"));
      }, Boolean);
      await idle(auto.id);
      // One failure, one incident: the rejection was reported where it
      // happened, and Claude settling the interrupt as exit_before_result
      // must not file the same broken turn a second time.
      const incidents = await until(async () => {
        const state = await api("GET", "/api/bots?messages=0");
        const thread = state.bots.find((b: any) => b.id === chief.id)?.tasks?.find((t: any) => t.title === "Team incidents");
        return thread ? (await api("GET", `/api/threads/${thread.threadId}/messages?limit=100`)).messages : null;
      }, (msgs: any) => Array.isArray(msgs) && msgs.some((m: any) =>
        m.kind === "activity" && String(m.tool?.name ?? "").startsWith("Incident:") && m.threadRef?.botId === auto.id));
      // Chibi's incident thread is shared by the whole file; count this bot's.
      const chips = incidents.filter((m: any) => m.kind === "activity" && String(m.tool?.name ?? "").startsWith("Incident:") && m.threadRef?.botId === auto.id);
      expect(chips).toHaveLength(1);
      expect(String(chips[0]?.tool?.name)).toContain("computer unavailable — the Local VM could not be claimed for this turn");
      expect(chips[0]?.threadRef?.botId).toBe(auto.id);
      // Fail-closed outlives the turn: the teardown revokes the bridge's
      // capability, so a late poll can never fall through to held:false
      // and forward a screen call onto a VM this turn never claimed.
      expect((await gate(autoComputer)).status).toBe(401);
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${auto.id}/interrupt`, {}); await idle(auto.id);
      await api("DELETE", `/api/bots/${auto.id}`);
      await api("POST", `/api/bots/${chief.id}/interrupt`, {}); await idle(chief.id);
    }
  });

  it("lets an uncontended first screen call through with an honest answer (issue #1361 AC3)", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: auto } = await api("POST", "/api/bots", { name: "Free VM Auto" });
    try {
      await api("PATCH", `/api/bots/${auto.id}`, { browser: false });
      await api("POST", `/api/bots/${auto.id}/messages`, { text: "Take a screenshot" });
      const autoComputer = computer(await dump());
      expect(autoComputer).toBeTruthy();
      // Nobody holds the VM. The gate fires the deferred claim, lets it
      // land, and answers truthfully: the very first screen call proceeds.
      // Answering held here — as an unconditional "fire and refuse" did —
      // told every Auto VM turn that another thread had the computer.
      expect(await (await gate(autoComputer)).json()).toEqual({ held: false, helpOpen: false });
      const state = await api("GET", "/api/bots?messages=30");
      const activities = (state.bots.find((b: any) => b.id === auto.id)?.messages ?? [])
        .filter((m: any) => m.kind === "activity").map((m: any) => m.tool?.name ?? "");
      expect(activities.join("|")).not.toContain("Waiting for its turn");
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${auto.id}/interrupt`, {}); await idle(auto.id);
      await api("DELETE", `/api/bots/${auto.id}`);
    }
  });

  it("releases everything a rejected lazy claim took, so the next turn gets the VM (issue #1361 F2)", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: auto } = await api("POST", "/api/bots", { name: "Rejected then idle" });
    const { bot: next } = await api("POST", "/api/bots", { name: "Next VM user" });
    try {
      await api("PATCH", `/api/bots/${auto.id}`, { browser: false });
      await api("PATCH", `/api/bots/${next.id}`, { computer: "vm" });
      await api("POST", `/api/bots/${auto.id}/messages`, { text: "Use the VM" });
      const autoComputer = computer(await dump());
      vmState({ failed: true });
      expect((await (await gate(autoComputer)).json() as any).held).toBe(true);
      // The rejected claim had already bound the turn resource and taken
      // the exclusive lease. The auto turn is still running — only its
      // screen calls are refused — so without an explicit unwind the
      // desktop stays serialised behind a turn that never got it, which is
      // the exact symptom this feature exists to remove.
      vmState();
      rmSync(dumpFile, { force: true });
      await api("POST", `/api/bots/${next.id}/messages`, { text: "Hold the VM" });
      expect(computer(await dump())).toBeTruthy();
      await until(async () => (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.id === next.id)?.busy, Boolean);
      const state = await api("GET", "/api/bots?messages=30");
      const activities = (state.bots.find((b: any) => b.id === next.id)?.messages ?? [])
        .filter((m: any) => m.kind === "activity").map((m: any) => m.tool?.name ?? "");
      expect(activities.join("|")).not.toContain("Waiting for its turn");
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${auto.id}/interrupt`, {}); await api("POST", `/api/bots/${next.id}/interrupt`, {});
      await idle(auto.id); await idle(next.id);
      await api("DELETE", `/api/bots/${auto.id}`); await api("DELETE", `/api/bots/${next.id}`);
    }
  });
  it.each(["timeout", "stall"])("releases %s bookkeeping after the interrupt grace period", async (failure) => {
    const { bots, group } = await room();
    vmState({ timeout: failure === "timeout" });
    await send(group.id);
    const c = computer(await dump());
    if (failure === "stall") vmState({ stall: true });
    await idle(bots[0].id);
    expect((await gate(c)).status).toBe(401);
    // The failed turn is an incident for General's Chief, the built-in Chibi;
    // stop its triage turn so only this test's stale bookkeeping is in play.
    const chibi = (await api("GET", "/api/bots?messages=0")).bots.find((b: any) => b.builtin === "chibi");
    for (const task of chibi.tasks ?? []) if (task.busy) await api("POST", `/api/bots/${chibi.id}/interrupt`, { threadId: task.threadId });
    await idle(chibi.id);
    // Mode changes reject stale localVmActiveThreads even after the bot is idle.
    await api("PATCH", "/api/config", { localVm: { mode: "per-bot", maxInstances: 2 } });
    vmState({ noContainers: true });
    await api("PATCH", "/api/config", { localVm: { mode: "shared", maxInstances: 2 } });
    vmState();
  });

  // The owner's report (0.1.95): Chibi, pinned to the shared Local VM, could
  // not answer "hi" while Claude ran a long build on that desktop — every
  // explicit Local VM turn claimed the lease at dispatch.
  it("runs a chat-only explicit Local VM turn to completion while another bot holds the lease", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: holder } = await api("POST", "/api/bots", { name: "Long build" });
    const { bot: chatty } = await api("POST", "/api/bots", { name: "Chat only" });
    try {
      for (const bot of [holder, chatty]) await api("PATCH", `/api/bots/${bot.id}`, { computer: "vm", browser: false });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Build the iOS app" });
      const holderComputer = computer(await dump());
      // The holder's first screen call takes the lease for the rest of its turn.
      expect(await (await gate(holderComputer)).json()).toEqual({ held: false, helpOpen: false });
      rmSync(dumpFile, { force: true });
      await api("POST", `/api/bots/${chatty.id}/messages`, { text: "hi" });
      // Dispatched while the holder still owns the desktop: the tools are
      // mounted, nothing was claimed.
      expect(computer(await dump())).toBeTruthy();
      expect(await (await gate(holderComputer)).json()).toEqual({ held: false, helpOpen: false });
      writeFileSync(finishFile, "finish");
      await idle(chatty.id);
      const state = await api("GET", "/api/bots?messages=30");
      const messages = state.bots.find((b: any) => b.id === chatty.id)?.messages ?? [];
      expect(messages.some((m: any) => m.role === "bot" && String(m.text ?? "").includes("reply to:"))).toBe(true);
      expect(messages.filter((m: any) => m.kind === "activity").map((m: any) => m.tool?.name ?? "").join("|")).not.toContain("Waiting for its turn");
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${chatty.id}/interrupt`, {}); await api("POST", `/api/bots/${holder.id}/interrupt`, {});
      await idle(chatty.id); await idle(holder.id);
      await api("DELETE", `/api/bots/${chatty.id}`); await api("DELETE", `/api/bots/${holder.id}`);
    }
  });

  it("holds an explicit Local VM turn's first screen call for the holder, not its dispatch, then proceeds", async () => {
    vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: holder } = await api("POST", "/api/bots", { name: "Desktop holder" });
    const { bot: waiter } = await api("POST", "/api/bots", { name: "Screen waiter" });
    try {
      for (const bot of [holder, waiter]) await api("PATCH", `/api/bots/${bot.id}`, { computer: "vm", browser: false });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Hold the VM" });
      const holderComputer = computer(await dump());
      expect(await (await gate(holderComputer)).json()).toEqual({ held: false, helpOpen: false });
      rmSync(dumpFile, { force: true });
      await api("POST", `/api/bots/${waiter.id}/messages`, { text: "Take a screenshot" });
      const waiterComputer = computer(await dump());
      const activities = async (): Promise<string[]> => ((await api("GET", "/api/bots?messages=30")).bots.find((b: any) => b.id === waiter.id)?.messages ?? [])
        .filter((m: any) => m.kind === "activity").map((m: any) => String(m.tool?.name ?? ""));
      // Running, and no wait before any screen work.
      expect((await activities()).join("|")).not.toContain("Waiting for its turn");
      // The first screen call queues behind the holder: pending, so the
      // bridge holds that one call, and the existing wait chip names who.
      expect(await (await gate(waiterComputer)).json()).toEqual({ held: true, helpOpen: false, pending: true,
        blockedReason: "Another thread is using this computer. This call was not performed. Pause computer work until that thread finishes, then take a fresh screenshot before acting." });
      await until(activities, (names: string[]) => names.some((name) => name.startsWith("Waiting for its turn on this computer — Desktop holder")));
      await api("POST", `/api/bots/${holder.id}/interrupt`, {}); await idle(holder.id);
      await until(activities, (names: string[]) => names.some((name) => name.startsWith("Computer free")));
      expect(await (await gate(waiterComputer)).json()).toEqual({ held: false, helpOpen: false });
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${waiter.id}/interrupt`, {}); await api("POST", `/api/bots/${holder.id}/interrupt`, {});
      await idle(waiter.id); await idle(holder.id);
      await api("DELETE", `/api/bots/${waiter.id}`); await api("DELETE", `/api/bots/${holder.id}`);
    }
  });

  it("does not create a missing Local VM at dispatch: its first screen call claims and boots it", async () => {
    // A remembered Cua Driver tool list lets the bridge stand in until the
    // first tool call, so a VM the idle timer removed is no reason to claim
    // (or wait) before the turn starts.
    const toolCache = join(fixtureHome, "data", "local-vm-cua-tools.json");
    writeFileSync(toolCache, JSON.stringify({ toolsList: { tools: [{ name: "screenshot", inputSchema: { type: "object" } }] } }));
    vmState({ missing: true, allowRun: true }); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot: holder } = await api("POST", "/api/bots", { name: "Missing VM holder" });
    const { bot } = await api("POST", "/api/bots", { name: "Missing VM user" });
    try {
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "vm", browser: false });
      await api("PATCH", `/api/bots/${holder.id}`, { computer: "vm", browser: false });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "hi" });
      const c = computer(await dump());
      expect(c.env.OMB_DEFER_CONNECT).toBe("1");
      expect(c.env.OMB_TOOL_CACHE).toBe(toolCache);
      // Nothing was created or claimed: another bot's turn takes the whole
      // desktop without waiting behind this one.
      expect(JSON.parse(readFileSync(stateFile, "utf8")).runs).toBeUndefined();
      rmSync(dumpFile, { force: true });
      await api("POST", `/api/bots/${holder.id}/messages`, { text: "Use the VM" });
      const holderComputer = computer(await dump());
      expect(await (await gate(holderComputer)).json()).toEqual({ held: false, helpOpen: false });
      expect(JSON.parse(readFileSync(stateFile, "utf8")).runs).toBe(1);
      const holderMessages = (await api("GET", "/api/bots?messages=30")).bots.find((b: any) => b.id === holder.id)?.messages ?? [];
      expect(JSON.stringify(holderMessages)).not.toContain("Waiting for its turn");
    } finally {
      rmSync(toolCache, { force: true });
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await api("POST", `/api/bots/${holder.id}/interrupt`, {});
      await idle(bot.id); await idle(holder.id);
      await api("DELETE", `/api/bots/${bot.id}`); await api("DELETE", `/api/bots/${holder.id}`);
      vmState();
    }
  });
});
