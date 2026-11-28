// Primary Bot through the real server and the fake Claude CLI. Chibi sweeps
// the team: an empty sweep costs nothing at all; a thread stuck on the
// person plus a failed routine give Chibi one sweep turn and the person one
// check-in; the same state swept again sends nothing; quiet hours hold the
// check-in back; off means nothing runs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { PRIMARY_BOT_THREAD_TITLE } from "./primary-bot.ts";

it("sweeps for free, steps in once, checks in once, keeps quiet hours, and stays off when off", async () => {
  const fixture = await launchVerificationServer();
  const { url, dataDir } = fixture.info;
  const api = async (method: string, path: string, body?: unknown, expectedStatus = 200) => {
    const response = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(value)}`).toBe(expectedStatus);
    return value;
  };
  const control = (args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  const messages = async (threadId: string) => (await api("GET", `/api/threads/${threadId}/messages?limit=200`)).messages as any[];
  const botsNow = async () => (await api("GET", "/api/bots")).bots as any[];
  const callsLog = join(dataDir, "engine-calls.log");
  const engineCalls = () => existsSync(callsLog) ? readFileSync(callsLog, "utf8").trim().split("\n").filter(Boolean) : [];
  // The ledger is appended asynchronously (its directory with the first row),
  // so checks on it wait for the row they mean.
  const ledgerRows = () => !existsSync(join(dataDir, "usage")) ? [] : readdirSync(join(dataDir, "usage")).flatMap((file) =>
    readFileSync(join(dataDir, "usage", file), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  const sweep = async () => {
    const result = await api("POST", "/api/primary-bot/sweep");
    expect(result.done, JSON.stringify(result)).toBe(true);
    return result.record;
  };
  const checkIns = async (chibi: any) => (await messages(chibi.threadId)).filter((m) => m.role === "bot" && m.kind === "text" && Boolean(m.checkIn));
  const failedRoutineRun = async (routineId: string) => {
    const { run } = await api("POST", `/api/routines/${routineId}/run`, undefined, 201);
    await expect.poll(async () => (await api("GET", "/api/routines")).runs.find((candidate: any) => candidate.id === run.id)?.status, { timeout: 30_000 }).toBe("failed");
  };
  const chibiIdle = async (chibiId: string) =>
    expect.poll(async () => (await botsNow()).find((bot) => bot.id === chibiId)?.tasks?.every((task: any) => !task.busy), { timeout: 30_000 }).toBe(true);
  try {
    const chibi = (await botsNow()).find((bot) => bot.builtin === "chibi");
    expect(chibi).toBeTruthy();
    // Sweeps here are run by hand; nothing automatic races the test.
    expect((await api("GET", "/api/primary-bot")).settings).toMatchObject({ enabled: true, intervalMinutes: 30, quietHours: { enabled: true, start: 1320, end: 420 } });
    await api("PUT", "/api/primary-bot", { intervalMinutes: 0, waitingMinutes: 0, quietHours: { enabled: false } });

    const ada = (await control(["new-bot", "--name", "Ada"])).bot;
    const adaMain = (await botsNow()).find((bot) => bot.id === ada.id).threadId;
    // Ada's main thread asks the person to approve a push; every other
    // thread of Ada's (her routine runs) crashes; Chibi's turns succeed.
    // Every real turn is logged, so engine calls can be counted.
    const wrapper = join(dataDir, "primary-bot-cli.mjs");
    writeFileSync(wrapper, [
      "#!/usr/bin/env node",
      'import { appendFileSync, readFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'const at = process.argv.indexOf("--mcp-config");',
      'const env = at < 0 ? {} : JSON.parse(readFileSync(process.argv[at + 1], "utf8")).mcpServers?.agents?.env ?? {};',
      'const thread = env.OMB_THREAD_ID ?? "probe";',
      `if (thread !== "probe") appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ bot: env.OMB_BOT_ID, thread }) + "\\n");`,
      `if (env.OMB_BOT_ID === ${JSON.stringify(ada.id)} && thread === ${JSON.stringify(adaMain)}) {`,
      '  process.env.FAKE_CLAUDE_ASK = "1";',
      '  process.env.FAKE_CLAUDE_TOOL_CALLS = JSON.stringify([{ name: "Bash", input: { command: "git push origin main" } }]);',
      `} else if (env.OMB_BOT_ID === ${JSON.stringify(ada.id)}) process.env.FAKE_CLAUDE_MODE = "exit-early";`,
      `process.env.FAKE_CLAUDE_DUMP = join(${JSON.stringify(dataDir)}, thread + ".json");`,
      `await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "server/testing/fake-claude-cli.ts")).href)});`,
    ].join("\n"), { mode: 0o700 });
    await api("PATCH", "/api/instances/claude", { cli: wrapper });

    // 1. Nothing is stuck: the sweep is free. No engine call, no thread, no message.
    const empty = await sweep();
    expect(empty).toMatchObject({ findings: 0, turn: false, checkIn: false, costUsd: 0, reason: "manual" });
    expect(engineCalls()).toEqual([]);
    expect((await botsNow()).find((bot) => bot.id === chibi.id).tasks.some((task: any) => task.title === PRIMARY_BOT_THREAD_TITLE)).toBe(false);
    expect(await checkIns(chibi)).toEqual([]);
    await expect.poll(() => ledgerRows().find((row) => row.source === "sweep")).toMatchObject({ botId: chibi.id, costUsd: 0, input: 0, output: 0, trigger: { kind: "routine", routineId: "primary-bot" },
      sweep: { findings: 0, turn: false, checkIn: false, turnCostUsd: 0 } });

    // 2. Ada waits on the person, and her routine fails.
    await control(["send", "--bot", ada.id, "--text", "Push the fix."]);
    await expect.poll(async () => (await messages(adaMain)).some((m) => m.kind === "options" && m.card?.requestId && !m.card.answered), { timeout: 30_000 }).toBe(true);
    const { routine } = await api("POST", "/api/routines", {
      name: "Nightly report", prompt: "Write the nightly report.", botId: ada.id, enabled: false,
      schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
    }, 201);
    await failedRoutineRun(routine.id);
    // the routine failure also reached Chibi as an incident; let that settle
    await chibiIdle(chibi.id);
    const callsBefore = engineCalls().length;

    // 3. One sweep: one turn for Chibi, one check-in for the person.
    const stuck = await sweep();
    expect(stuck).toMatchObject({ turn: true, checkIn: true, handled: 0 });
    expect(stuck.findings).toBeGreaterThanOrEqual(2);
    const sweepThread = (await botsNow()).find((bot) => bot.id === chibi.id).tasks.find((task: any) => task.title === PRIMARY_BOT_THREAD_TITLE);
    expect(sweepThread).toBeTruthy();
    const sweepCalls = engineCalls().slice(callsBefore).filter((call) => JSON.parse(call).thread === sweepThread.threadId);
    expect(sweepCalls).toHaveLength(1);
    const run = JSON.parse(readFileSync(join(dataDir, `${sweepThread.threadId}.json`), "utf8"));
    const prompt = JSON.stringify(run.prompt);
    expect(prompt).toContain("[Primary Bot sweep from Atomic, not from the person.");
    expect(prompt).toContain("Nightly report");
    // the approval is the person's; it never reaches Chibi's turn
    expect(prompt).not.toContain("git push origin main");
    expect(run.systemPrompt).toContain("Primary Bot");
    const [checkIn] = await checkIns(chibi);
    expect((await checkIns(chibi))).toHaveLength(1);
    expect(checkIn.text).toContain("needs your decision");
    expect(checkIn.checkIn.items[0].target).toMatchObject({ botId: ada.id, threadId: adaMain });
    expect(checkIn.text).not.toContain("chibi://");
    expect(checkIn.text).not.toContain("Nightly report");
    expect(checkIn.text).not.toMatch(/—/);
    // the sweep turn is booked to the Primary Bot sweep, beside its free pre-check row
    await expect.poll(() => ledgerRows().some((row) => row.threadId === sweepThread.threadId && !row.source &&
      row.trigger?.routineId === "primary-bot"), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => ledgerRows().filter((row) => row.source === "sweep").at(-1)).toMatchObject({ sweep: { turn: true, checkIn: true } });

    // 4. Nothing changed: the next sweep sends nothing and calls no engine.
    const callsAfterTurn = engineCalls().length;
    const again = await sweep();
    expect(again).toMatchObject({ turn: false, checkIn: false, costUsd: 0 });
    expect(engineCalls()).toHaveLength(callsAfterTurn);
    expect(await checkIns(chibi)).toHaveLength(1);

    // 5. Quiet hours: a new failure still gets Chibi's turn, but no check-in.
    const hour = new Date().getHours();
    await api("PUT", "/api/primary-bot", { quietHours: { enabled: true, start: ((hour + 23) % 24) * 60, end: ((hour + 1) % 24) * 60 } });
    await failedRoutineRun(routine.id);
    await chibiIdle(chibi.id);
    const quiet = await sweep();
    expect(quiet).toMatchObject({ turn: true, checkIn: false });
    expect(await checkIns(chibi)).toHaveLength(1);

    // 6. Off: nothing runs, by hand or otherwise.
    await failedRoutineRun(routine.id);
    await chibiIdle(chibi.id);
    await api("PUT", "/api/primary-bot", { enabled: false, quietHours: { enabled: false } });
    const historyBefore = (await api("GET", "/api/primary-bot")).history.length;
    const callsBeforeOff = engineCalls().length;
    expect((await api("POST", "/api/primary-bot/sweep", undefined, 409)).error).toMatch(/Primary Bot is off/);
    expect((await api("GET", "/api/primary-bot")).history).toHaveLength(historyBefore);
    expect(engineCalls()).toHaveLength(callsBeforeOff);
    expect(await checkIns(chibi)).toHaveLength(1);

    // The intro is recorded once per install.
    expect((await api("GET", "/api/primary-bot")).introSeenAt).toBeUndefined();
    const seen = (await api("POST", "/api/primary-bot/intro")).introSeenAt;
    expect(typeof seen).toBe("number");
    expect((await api("POST", "/api/primary-bot/intro")).introSeenAt).toBe(seen);
  } finally {
    await fixture.close();
  }
}, 240_000);

it("keeps Chibi the only Primary Bot, and moves another bot into Chibi without changing Chibi's name or look", async () => {
  const fixture = await launchVerificationServer();
  const { url } = fixture.info;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const ok = async (method: string, path: string, body?: unknown, status = 200) => {
    const result = await call(method, path, body);
    expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBe(status);
    return result.body;
  };
  const bots = async () => (await ok("GET", "/api/bots")).bots as any[];
  try {
    const chibi = (await bots()).find((bot) => bot.builtin === "chibi");
    const identity = { name: chibi.name, color: chibi.color, avatarUrl: chibi.avatarUrl, avatarCrop: chibi.avatarCrop };
    const scout = (await ok("POST", "/api/bots", { name: "Scout", title: "Researcher" }, 201)).bot;
    await ok("PATCH", `/api/bots/${scout.id}`, { soul: "You find sources and cite them." });

    // No route makes another bot the Primary Bot: each refuses in the same words.
    const refusals = [
      await call("PATCH", `/api/bots/${scout.id}`, { primaryBot: true }),
      await call("PATCH", `/api/bots/${scout.id}/profile`, { mainAgent: true }),
      await call("PUT", "/api/primary-bot", { botId: scout.id }),
      await call("PUT", "/api/primary-bot", { primaryBotId: scout.id }),
      await call("POST", "/api/bots", { name: "Another", primaryBot: true }),
    ];
    for (const refused of refusals) {
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(refused.body.error).toMatch(/^Chibi is Atomic's Primary Bot\./);
    }
    expect((await ok("GET", "/api/primary-bot")).botId).toBe(chibi.id);
    expect((await bots()).some((bot) => bot.name === "Another")).toBe(false);

    // Scout has instructions, memory, a skill, a routine and a conversation.
    await ok("PUT", `/api/bots/${scout.id}/memory/file`, { path: "MEMORY.md", text: "- The person prefers primary sources." });
    await ok("PUT", `/api/bots/${scout.id}/memory/file`, { path: "memory/clients.md", text: "Acme: weekly report on Mondays." });
    const skill = "---\nname: cite-sources\ndescription: Cite every source.\n---\nAlways cite sources.\n";
    await ok("POST", `/api/bots/${scout.id}/skill-template`, { name: "cite-sources", description: "Cite every source.", source: "test", text: skill, enabled: false }, 201);
    const { routine } = await ok("POST", "/api/routines", {
      name: "Monday sources", prompt: "Collect sources.", botId: scout.id, enabled: false,
      schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
    }, 201);
    await runControlOmb(["send", "--bot", scout.id, "--text", "Find three sources on solar.", "--url", url]);
    expect((await runControlOmb(["wait", "--bot", scout.id, "--timeout", "30", "--url", url]) as any).status).toBe("settled");
    const scoutThread = (await bots()).find((bot) => bot.id === scout.id).threadId;

    // Chibi cannot move into itself; a missing bot is a 404.
    expect((await call("POST", "/api/primary-bot/move", { botId: chibi.id })).status).toBe(400);
    expect((await call("POST", "/api/primary-bot/move", { botId: "no-such-bot" })).status).toBe(404);

    const moved = await ok("POST", "/api/primary-bot/move", { botId: scout.id });
    expect(moved).toMatchObject({ chibiId: chibi.id, from: "Scout", instructions: true, skills: 1, routines: 1 });
    expect(moved.memoryFiles).toBeGreaterThanOrEqual(2);
    expect(moved.threads).toBeGreaterThanOrEqual(1);

    const after = await bots();
    const chibiAfter = after.find((bot) => bot.id === chibi.id);
    // Chibi's name and look are exactly what they were; Scout's never reach it.
    expect({ name: chibiAfter.name, color: chibiAfter.color, avatarUrl: chibiAfter.avatarUrl, avatarCrop: chibiAfter.avatarCrop }).toEqual(identity);
    const profile = await ok("GET", `/api/bots/${chibi.id}/profile`).catch(() => null);
    const soul = profile?.soul ?? profile?.bot?.soul ?? chibiAfter.soul ?? "";
    expect(soul).toContain("## From Scout");
    expect(soul).toContain("You find sources and cite them.");
    // its memory, skill, routine and conversation are Chibi's now
    expect((await ok("GET", `/api/bots/${chibi.id}/memory/file?path=${encodeURIComponent("memory/from-scout.md")}`)).text).toContain("primary sources");
    expect((await ok("GET", `/api/bots/${chibi.id}/memory/file?path=${encodeURIComponent("memory/from-scout-clients.md")}`)).text).toContain("Acme");
    expect((await ok("GET", `/api/bots/${chibi.id}/skills`)).skills.map((entry: any) => entry.name)).toContain("cite-sources");
    expect((await ok("GET", "/api/routines")).routines.find((entry: any) => entry.id === routine.id).botId).toBe(chibi.id);
    expect(chibiAfter.tasks.some((task: any) => task.threadId === scoutThread && task.archivedAt)).toBe(true);
    // Scout is archived, not deleted
    const scoutAfter = after.find((bot) => bot.id === scout.id);
    expect(scoutAfter).toMatchObject({ name: "Scout", hidden: true });

    // And still no route changes Chibi's name or look.
    expect((await call("PATCH", `/api/bots/${chibi.id}`, { name: "Scout" })).status).toBe(403);
    expect((await call("PATCH", `/api/bots/${chibi.id}/profile`, { avatarUrl: null })).status).toBe(403);
    expect((await bots()).find((bot) => bot.id === chibi.id).name).toBe(identity.name);
  } finally {
    await fixture.close();
  }
}, 120_000);
