// Chibi reaches and manages every company bot (Erick, 2026-10-14), through
// the real server and the real agents MCP proxy on the scripted fake engine.
//
// A bot made in a team Chibi neither belongs to nor manages shows up in
// Chibi's list_bots and takes Chibi's handoff, with no team grant or peer
// list, and Chibi manages that team's room. That bot reaches Chibi one to
// one, still cannot reach a bot in another team, and what it hands a teammate
// shows up for Chibi.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";

const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("Chibi reaches every company bot", () => {
  let session: VerificationServer;
  let chibi: any;
  let ops: any;
  let designer: any;
  let opsTwo: any;
  let plan: Record<string, unknown> = {};

  const cli = (...args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: session.info.url } }) as Promise<any>;
  const api = (path: string, body?: unknown, method = "POST") =>
    request(path, body === undefined ? {} : { method, body: JSON.stringify(body) }, session.info.url) as Promise<any>;
  const get = (path: string) => request(path, {}, session.info.url) as Promise<any>;
  const planPath = () => join(session.info.dataDir, "room-plan.json");
  const evidence = (): any[] => existsSync(`${planPath()}.evidence.jsonl`)
    ? readFileSync(`${planPath()}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const nodes = (): any[] => existsSync(join(session.info.dataDir, "room-handoffs.json"))
    ? JSON.parse(readFileSync(join(session.info.dataDir, "room-handoffs.json"), "utf8"))
    : [];
  const turn = async (bot: any, text: string) => {
    writeFileSync(planPath(), JSON.stringify(plan));
    const before = evidence().length;
    await cli("send", "--bot", bot.id, "--text", text);
    expect((await cli("wait", "--bot", bot.id, "--timeout", "40")).status).toBe("settled");
    return evidence().slice(before);
  };
  const toolResult = (entry: any, tool: string) => entry.evidence.find((item: any) => item.step?.tool === tool)?.response;
  const coordinateResult = (entry: any) => entry.evidence.find((item: any) => item.step && !item.step.tool)?.response;

  beforeAll(async () => {
    session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
    chibi = (await get("/api/bots")).bots.find((bot: any) => bot.builtin === "chibi");
    expect(chibi).toBeTruthy();
    // Made after the server started, in teams nobody gave Chibi.
    ops = (await api("/api/bots", { name: "Ops", section: "Operations" })).bot;
    designer = (await api("/api/bots", { name: "Designer", section: "Design" })).bot;
    opsTwo = (await api("/api/bots", { name: "Ops Two", section: "Operations" })).bot;
    const fresh = (await get("/api/bots")).bots.find((bot: any) => bot.id === chibi.id);
    expect(fresh.managedSections ?? []).not.toContain("Operations");
    expect(fresh.peers).toBeUndefined();
  }, 60_000);

  beforeEach(() => {
    plan = {};
  });

  afterAll(async () => {
    await session?.close();
  });

  it("lists and hands work to a bot outside its teams, with no grant", async () => {
    plan[chibi.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { arguments: { bot_ids: [ops.id], request_key: "ops-review", message: "Run the weekly ops review." } },
      ],
      reply: "Asked Ops",
      resumeReply: "Ops finished the review",
    };
    plan[ops.id] = { reply: "Weekly ops review done" };
    const turns = await turn(chibi, "Have Ops run the weekly review.");
    expect(turns.map((entry) => entry.botId)).toEqual([chibi.id, ops.id, chibi.id]);
    const listed = toolResult(turns[0], "list_bots").result.content[0].text as string;
    expect(listed).toContain(ops.id);
    expect(listed).toContain(designer.id);
    expect(coordinateResult(turns[0]).result.isError).toBeFalsy();
    expect(turns[0].system).toContain("reach and manage every other company bot in every team");
    expect(nodes().find((entry) => entry.botId === ops.id)).toMatchObject({ status: "completed" });
    expect(JSON.stringify(turns[2].prompt)).toContain("Weekly ops review done");
  }, 60_000);

  it("manages a room in another team, keeping the room's team boundary", async () => {
    const roomId = (await api("/api/groups", { name: "Ops room", memberIds: [ops.id, opsTwo.id], section: "Operations" })).group.id;
    plan[chibi.id] = {
      steps: [
        { tool: "list_rooms", arguments: {} },
        { tool: "manage_room", arguments: { room_id: roomId, action: "rename", name: "Operations room" } },
        { tool: "manage_room", expectError: true, arguments: { room_id: roomId, action: "add_members", member_bot_ids: [designer.id] } },
      ],
      reply: "Renamed it",
    };
    const turns = await turn(chibi, "Rename the Ops room and add Designer.");
    const listed = toolResult(turns[0], "list_rooms").result.content[0].text as string;
    expect(listed).toContain(`[id: ${roomId}]`);
    const managed = turns[0].evidence.filter((item: any) => item.step?.tool === "manage_room").map((item: any) => item.response.result);
    expect(managed[0].isError).toBeFalsy();
    expect(managed[1].isError).toBe(true);
    expect(managed[1].content[0].text).toContain("reach every other member's team");
    const saved = (await get("/api/bots")).groups.find((group: any) => group.id === roomId);
    expect(saved.name).toBe("Operations room");
    expect(saved.memberIds).not.toContain(designer.id);
  }, 60_000);

  it("reaches Chibi one to one, and no other team's bot", async () => {
    plan[ops.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { expectError: true, arguments: { bot_ids: [designer.id], request_key: "design", message: "Make a slide." } },
        { arguments: { bot_ids: [chibi.id], request_key: "chibi", message: "Need your decision on the ops review." } },
      ],
      reply: "Asked Chibi",
      resumeReply: "Chibi decided",
    };
    plan[chibi.id] = { reply: "Go ahead with the review" };
    const turns = await turn(ops, "Ask Designer and Chibi for help.");
    expect(turns.map((entry) => entry.botId)).toEqual([ops.id, chibi.id, ops.id]);
    const listed = toolResult(turns[0], "list_bots").result.content[0].text as string;
    expect(listed).not.toContain(designer.id);
    expect(listed).toContain(chibi.id);
    expect(nodes().find((entry) => entry.botId === chibi.id && entry.parentId)).toMatchObject({ status: "completed" });
    expect(JSON.stringify(turns[2].prompt)).toContain("Go ahead with the review");
  }, 60_000);

  it("knows what other bots hand each other, and no other bot does", async () => {
    // Nobody saved a choice here, so collaboration is on.
    plan[ops.id] = {
      steps: [{ arguments: { bot_ids: [opsTwo.id], request_key: "vendor", message: "Check the vendor invoice." } }],
      reply: "Asked Ops Two",
      resumeReply: "Invoice checked",
    };
    plan[opsTwo.id] = { reply: "The invoice is right" };
    expect((await turn(ops, "Get the vendor invoice checked.")).map((entry) => entry.botId)).toEqual([ops.id, opsTwo.id, ops.id]);

    const ask = { steps: [{ tool: "list_threads", arguments: {} }], reply: "Here it is" };
    plan[chibi.id] = ask;
    plan[designer.id] = ask;
    const [seen] = await turn(chibi, "What is the team working on?");
    // This is not the desktop app, so the request's own words stay out.
    const row = "@Ops asked @Ops Two (finished";
    const told = JSON.stringify(seen.prompt);
    expect(told).toContain(row);
    expect(toolResult(seen, "list_threads").result.content[0].text).toContain(row);
    const [other] = await turn(designer, "What is the team working on?");
    expect(JSON.stringify([other.system, other.prompt, toolResult(other, "list_threads")])).not.toContain("asked @Ops Two");
  }, 60_000);
});
