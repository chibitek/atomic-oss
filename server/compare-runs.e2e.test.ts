import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { handleToolCall, request } from "../scripts/mcp-server.ts";
import type { CompareRun } from "./compare-runs.ts";

it.each([false, true])("runs Compare through the real proxy with REA, full outputs and partial failure (room: %s)", async room => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const cli = (...args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: session.info.url } });
  const api = (path: string, body: unknown) => request(path, { method: "PATCH", body: JSON.stringify(body) }, session.info.url);
  try {
    await api("/api/config", { features: { allBotCollaboration: true } });
    const create = async (name: string) => (await cli("new-bot", "--name", name, "--section", "Engineering") as { bot: { id: string; activeTaskId: string } }).bot;
    const chief = await create("Sample lead");
    const first = await create("Sample reviewer");
    const second = await create("Sample analyst");
    await api(`/api/bots/${chief.id}`, { chiefOfStaff: true });
    await api(`/api/bots/${first.id}`, { mcpServers: ["rea-2"] });
    const channel = room ? (await handleToolCall("create_channel", { name: "Sample comparison", member_ids: [chief.id, first.id, second.id] },
      (path, options) => request(path, options, session.info.url)) as { channel: { id: string; activeTaskId: string } }).channel : undefined;
    const threadId = channel?.activeTaskId ?? chief.activeTaskId;
    const prompt = "Compare this question <script>unsafe</script>";
    const args = { bot_ids: [first.id, second.id], message: prompt, request_key: "compare-fixture" };
    const fullOutput = "Complete review. ".repeat(1000).trim();
    writeFileSync(join(session.info.dataDir, "room-plan.json"), JSON.stringify({
      [chief.id]: { steps: [
        { tool: "compare_bots", arguments: { ...args, bot_ids: [first.id] }, expectError: true },
        { tool: "compare_bots", arguments: args },
        { tool: "compare_bots", arguments: args },
      ], reply: "Comparing", resumeReply: "Comparison complete with one failed participant" },
      [first.id]: { reply: fullOutput },
      [second.id]: { fail: true },
    }));
    if (channel) await cli("send-channel", "--channel", channel.id, "--text", "@Sample lead Compare the two selected bots");
    else await cli("send", "--bot", chief.id, "--task", threadId, "--text", "Compare the two selected bots");
    expect(await cli("wait", ...(channel ? ["--channel", channel.id] : ["--bot", chief.id, "--task", threadId]), "--timeout", "30")).toMatchObject({ status: "settled" });
    const readRuns = (): CompareRun[] => existsSync(join(session.info.dataDir, "compare-runs.json"))
      ? JSON.parse(readFileSync(join(session.info.dataDir, "compare-runs.json"), "utf8")) : [];
    await expect.poll(() => readRuns()[0]?.entries.map(e => e.status), { timeout: 15_000 }).toEqual(["completed", "failed"]);
    const runs = readRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.folder).toBe(join(session.info.dataDir, "task-workspaces", chief.id, threadId, `compare-${run.id}`));
    expect(run.entries.every(e => e.requestId && e.actual)).toBe(true);
    expect(readFileSync(run.entries[0]!.outputPath, "utf8")).toBe(fullOutput);
    expect(readFileSync(run.entries[1]!.outputPath, "utf8")).not.toBe("Waiting for output");
    const html = readFileSync(join(run.folder, "index.html"), "utf8");
    expect(html).toContain("Same actual model as another result");
    expect(html).toContain("Task logging pending");
    expect(html).not.toContain("<script>");
    expect(JSON.parse(readFileSync(join(run.folder, "receipt.json"), "utf8"))).toEqual(run);
    const nodes = JSON.parse(readFileSync(join(session.info.dataDir, "room-handoffs.json"), "utf8")) as { parentId?: string }[];
    expect(nodes.filter(n => n.parentId)).toHaveLength(2);
  } finally { await session.close(); }
}, 60_000);
