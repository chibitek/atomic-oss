// Silent failover for a team room member, through the real server
// (docs/chibitek/engine-tiers.md, "Automatic failover"). A room member's turn
// used to run on the bot's engine directly: no resting engine was passed
// over, no failure was classified or rested, nothing failed over, and the
// provider's raw error landed in the room. Now a member whose engine has an
// expired key (OpenCode's JSON-RPC "Internal error: This API key has expired
// ...") finishes the same turn on another engine with no error chip, the
// dead key rests, the next room turn never reaches it, and only when every
// engine is used up does the room get one plain line.
//
// A goal run's coordinator that fails over the same way still completes the
// goal, and its private control envelope never reaches the room.
//
// Fakes only, in a disposable home: OpenCode (the fake ACP agent with an
// expired key), Claude (fake CLI) as the engine that works, and a second
// Claude that answers as a goal coordinator. POSIX-gated like the other CLI
// e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROBE_PROMPT } from "./engine-probe.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
/** Provider words a person in the room must never see. */
const RAW_WORDS = /This API key has expired|OpenCode Console|Internal error|secret store/i;
const ENGINES = ["fakeOpenCode", "fakeClaude", "fakeGoalClaude"];
const GOAL_REPLY = "The summary is drafted.\n<openmaus-goal>{\"status\":\"completed\",\"detail\":\"Summary drafted after the engine switch.\"}</openmaus-goal>";

posixOnly("room member on an expired key fails over silently (e2e)", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let openCodePrompts: string;
  let openCodeModeFile: string;
  let stderr = "";
  let stream: SseRecorder;
  let models: Record<string, string> = {};

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 45_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const group = async (id: string) => ((await api("GET", "/api/bots?messages=0")).body.groups as any[]).find((entry) => entry.id === id);
  const roomMessages = async (threadId: string) => (await api("GET", `/api/threads/${threadId}/messages?limit=200`)).body.messages as any[];
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const shown = (messages: any[]) => JSON.stringify(messages.map((message) => ({ text: message.text, tool: message.tool?.name })));
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  const engine = async (instanceId: string) => (await api("GET", "/api/engine-tiers")).body.engines.find((entry: any) => entry.instanceId === instanceId);
  const openCodeTurns = () => (existsSync(openCodePrompts) ? readFileSync(openCodePrompts, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string) : [])
    .filter((text) => !text.includes(PROBE_PROMPT));
  const clearRests = async () => {
    for (const instanceId of ENGINES) await api("DELETE", `/api/engine-tiers/engines/${instanceId}/rest`);
  };
  /** A room whose only member is pinned to the expired OpenCode key, with
   * `rested` out of reach so the stand-in is known. */
  const room = async (name: string, rested: string[]) => {
    await clearRests();
    for (const instanceId of rested) expect((await api("POST", `/api/engine-tiers/engines/${instanceId}/rest`)).status).toBe(200);
    const bot = (await api("POST", "/api/bots", { name, modelSelection: { instanceId: "fakeOpenCode", model: models.fakeOpenCode } })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "research" });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    const created = await api("POST", "/api/groups", { name: `${name} room`, memberIds: [bot.id],
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return { bot, group: created.body.group };
  };
  /** One room round: the person's message, then the room settling. */
  const say = async (roomGroup: any, text: string) => {
    const before = (await roomMessages(roomGroup.threadId)).length;
    const sent = await api("POST", `/api/groups/${roomGroup.id}/messages`, { text });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await waitFor(async () => {
      const current = await group(roomGroup.id);
      const messages = await roomMessages(roomGroup.threadId);
      return !current?.busyBotId && messages.slice(before).some((message) => message.role === "bot");
    }, `the room round "${text}" to settle`);
    return (await roomMessages(roomGroup.threadId)).slice(before);
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-room-failover-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    openCodeModeFile = join(home, "opencode-mode");
    openCodePrompts = join(home, "opencode-prompts.ndjson");
    writeFileSync(openCodeModeFile, "opencode-key-expired");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        // The fictional key is a test value: the fake never sends it anywhere.
        fakeOpenCode: { driver: "opencodeGo", displayName: "OpenCode", config: { cli: FAKE_ACP, fullAuto: true },
          environment: { OPENCODE_API_KEY: "sample-expired-test-key", FAKE_ACP_MODELS: "opencode-go/sample-model",
            FAKE_ACP_MODE_FILE: openCodeModeFile, FAKE_ACP_PROMPT_LOG: openCodePrompts } },
        fakeClaude: { driver: "claudeAgent", displayName: "Claude", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGoalClaude: { driver: "claudeAgent", displayName: "Goal Claude", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" },
          environment: { FAKE_CLAUDE_REPLIES: JSON.stringify([GOAL_REPLY]) } },
      },
      engineTiers: { ladders: { research: [{ engine: "opencodeGo", modelClass: "Reposado" }] } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_ENGINE_PROBE_TICK_MS: "300" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await waitFor(async () => {
      const instances = (await api("GET", "/api/instances")).body.instances as any[];
      return ENGINES.every((id) => instances.find((instance) => instance.instanceId === id)?.models?.default);
    }, "every fake engine to list its models");
    const instances = (await api("GET", "/api/instances")).body.instances as any[];
    models = Object.fromEntries(instances.map((instance) => [instance.instanceId, instance.models?.default]));
    // Every engine in the same class (Reposado), so any can stand in.
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: Object.fromEntries(
      ENGINES.map((id) => [models[id], "Reposado"])) }));
    stream = await openSse(`${BASE}/api/events`);
  }, 90_000);

  afterAll(async () => {
    stream?.close();
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("finishes the member's turn on another engine with no error chip, rests the dead key, and skips it next round", async () => {
    const { bot, group: roomGroup } = await room("Sample Member", ["fakeGoalClaude"]);
    const mark = stream.frames.length;
    const messages = await say(roomGroup, "Draft the weekly summary for Example Co.");
    expect(errorChips(messages), shown(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake claude"]);
    expect(messages.find((message) => message.role === "bot" && message.kind === "text")?.from?.botId).toBe(bot.id);
    expect(shown(messages)).not.toMatch(RAW_WORDS);
    const switched = (await events(roomGroup.threadId)).filter((event: any) => event.type === "turn.engine_failover");
    expect(switched).toEqual([expect.objectContaining({ reason: "auth_failed",
      from: expect.objectContaining({ instanceId: "fakeOpenCode" }), to: expect.objectContaining({ instanceId: "fakeClaude" }) })]);
    // A permanently expired credential already has main's actionable account
    // path; it must not also create a Team incident.
    const bots = (await api("GET", "/api/bots?messages=0")).body.bots as any[];
    const chief = bots.find((entry) => entry.builtin === "chibi");
    const incidentThread = chief?.tasks?.find((task: any) => task.title === "Team incidents");
    const incidentMessages = incidentThread ? await roomMessages(incidentThread.threadId) : [];
    expect(incidentMessages.some((message) => message.threadRef?.botId === bot.id)).toBe(false);
    // Nothing about the failure reached a connected surface.
    const runtime = stream.frames.slice(mark).filter((frame) => frame.kind === "runtime").map((frame) => frame.event);
    expect(runtime.filter((event: any) => event.threadId === roomGroup.threadId && event.type === "runtime.error")).toEqual([]);
    expect(runtime.filter((event: any) => event.threadId === roomGroup.threadId && event.type === "content.delta")
      .map((event: any) => event.delta).join("")).not.toMatch(RAW_WORDS);
    // The dead key rests, and the bot's own default is left as it was.
    expect((await engine("fakeOpenCode")).rest).toMatchObject({ reason: "auth_failed" });
    const saved = ((await api("GET", "/api/bots?messages=0")).body.bots as any[]).find((entry) => entry.id === bot.id);
    expect(saved.modelSelection.instanceId).toBe("fakeOpenCode");

    // The next room round is placed on a free engine up front: OpenCode is
    // never sent the turn, and nothing has to fail over.
    const sent = openCodeTurns().length;
    const next = await say(roomGroup, "And the action items?");
    expect(errorChips(next), shown(next)).toEqual([]);
    expect(texts(next)).toEqual(["hello from fake claude"]);
    expect(openCodeTurns()).toHaveLength(sent);
    expect((await events(roomGroup.threadId)).filter((event: any) => event.type === "turn.engine_failover")).toHaveLength(1);
  }, 120_000);

  it("continues after a transient engine failure and raises a Team incident for the Chief", async () => {
    writeFileSync(openCodeModeFile, "usage-limit");
    const { bot, group: roomGroup } = await room("Sample Incident Member", ["fakeGoalClaude"]);
    const messages = await say(roomGroup, "Draft the incident summary.");
    writeFileSync(openCodeModeFile, "opencode-key-expired");
    expect(errorChips(messages), shown(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake claude"]);

    let incidentMessages: any[] = [];
    await waitFor(async () => {
      const bots = (await api("GET", "/api/bots?messages=0")).body.bots as any[];
      const chief = bots.find((entry) => entry.builtin === "chibi");
      const incidentThread = chief?.tasks?.find((task: any) => task.title === "Team incidents");
      if (!incidentThread) return false;
      incidentMessages = await roomMessages(incidentThread.threadId);
      return incidentMessages.some((message) => message.kind === "activity" && message.threadRef?.botId === bot.id &&
        message.threadRef?.threadId === roomGroup.threadId);
    }, "the room failover incident to reach the Chief");
    const incident = incidentMessages.find((message) => message.kind === "activity" && message.threadRef?.botId === bot.id);
    expect(incident.tool.name).toContain('in the room "Sample Incident Member room"');
    expect(incident.tool.name).toContain("OpenCode");
    expect(incident.tool.name).toContain("failed (usage_limited)");
    expect(incident.tool.name).toContain("continued on Claude");
    await clearRests();
  }, 90_000);

  it("only when every engine is used up: one plain line in the room, never the provider's words", async () => {
    const { group: roomGroup } = await room("Sample Last Member", ["fakeClaude", "fakeGoalClaude"]);
    const messages = await say(roomGroup, "One more pass, please.");
    const chips = errorChips(messages);
    expect(chips, shown(messages)).toHaveLength(1);
    expect(chips[0].tool.name).toMatch(/OpenCode/);
    expect(shown(messages)).not.toMatch(RAW_WORDS);
    expect(texts(messages)).toEqual([]);
    await clearRests();
  }, 90_000);

  it("goal run: a coordinator that fails over still completes the goal, and its control envelope stays private", async () => {
    const { bot, group: roomGroup } = await room("Sample Coordinator", ["fakeClaude"]);
    const sent = await api("POST", `/api/groups/${roomGroup.id}/messages`, {
      text: "Draft the weekly summary for Example Co.", mode: "goal", sendId: "goal_send_room_failover_01",
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    let goalRun: any;
    await waitFor(async () => {
      goalRun = (await roomMessages(roomGroup.threadId)).find((message) => message.kind === "goal.run")?.goalRun;
      return goalRun?.status === "completed" || goalRun?.status === "failed" || goalRun?.status === "stopped";
    }, "the goal run to end");
    expect(goalRun).toMatchObject({ status: "completed", coordinatorBotId: bot.id, detail: "Summary drafted after the engine switch." });
    const messages = await roomMessages(roomGroup.threadId);
    expect(errorChips(messages), shown(messages)).toEqual([]);
    expect(shown(messages)).not.toMatch(RAW_WORDS);
    expect(JSON.stringify(messages)).not.toContain("<openmaus-goal>");
    expect((await events(roomGroup.threadId)).filter((event: any) => event.type === "turn.engine_failover")).toEqual([
      expect.objectContaining({ reason: "auth_failed", from: expect.objectContaining({ instanceId: "fakeOpenCode" }),
        to: expect.objectContaining({ instanceId: "fakeGoalClaude" }) }),
    ]);
    await clearRests();
  }, 90_000);
});
