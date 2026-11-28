// The Private Bot and Chibi link (docs/chibitek/team-room-and-personal-bot.md,
// "Private Bot and Chibi link", Erick 2026-10-09), through the real server
// and the real agents MCP proxy on the scripted fake engine.
//
// Chibi asks the Private Bot from an ordinary chat and gets its answer back;
// the Private Bot asks Chibi and gets Chibi's answer back. Every other
// company bot stays walled off both ways. The person's switch and the MDM key
// PrivateBotChibiLink each turn the link off, and each message across it
// leaves an admin activity row with ids and counts, never the words.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";

const posixOnly = describe.skipIf(process.platform === "win32");
const SECRET_ASK = "What is on the person's private agenda today?";
const SECRET_REPLY = "Dentist at 3 PM, keep it between us";

posixOnly("the Private Bot and Chibi link", () => {
  let session: VerificationServer;
  let chibi: any;
  let privateBot: any;
  let writer: any;
  let plan: Record<string, unknown> = {};

  const cli = (...args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: session.info.url } }) as Promise<any>;
  const api = (path: string, body?: unknown, method = "POST") =>
    request(path, body === undefined ? {} : { method, body: JSON.stringify(body) }, session.info.url) as Promise<any>;
  const get = (path: string) => request(path, {}, session.info.url) as Promise<any>;
  const planPath = () => join(session.info.dataDir, "room-plan.json");
  const save = () => writeFileSync(planPath(), JSON.stringify(plan));
  const evidence = (): any[] => existsSync(`${planPath()}.evidence.jsonl`)
    ? readFileSync(`${planPath()}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const nodes = (): any[] => existsSync(join(session.info.dataDir, "room-handoffs.json"))
    ? JSON.parse(readFileSync(join(session.info.dataDir, "room-handoffs.json"), "utf8"))
    : [];
  const audit = (): any[] => {
    const dir = join(session.info.dataDir, "admin-activity");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
      .filter((row) => row.action === "visibility.private-chibi-link");
  };
  const auditText = () => {
    const dir = join(session.info.dataDir, "admin-activity");
    return existsSync(dir) ? readdirSync(dir).map((file) => readFileSync(join(dir, file), "utf8")).join("\n") : "";
  };
  const messages = async (threadId: string) => (await get(`/api/threads/${threadId}/messages`)).messages as any[];
  const turn = async (bot: any, text: string) => {
    save();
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
    const created = await api("/api/personal-bot", { name: "Sunny", soul: "Keep my family plans to yourself." });
    privateBot = created.bot;
    expect(privateBot).toMatchObject({ personal: true, name: "Sunny" });
    // The fixture engine is the company's: keep its model below Mezcal so no
    // company-cost card stops the Private Bot's turn.
    await api(`/api/model-levels/overrides/${encodeURIComponent(privateBot.modelSelection.model)}`, { modelClass: "Plata" }, "PUT");
    writer = (await cli("new-bot", "--name", "Writer")).bot;
  }, 60_000);

  beforeEach(() => {
    plan = {};
  });

  afterAll(async () => {
    await session?.close();
  });

  it("is on by default, and says so in Settings > Private Bot", async () => {
    const view = await get("/api/personal-bot");
    expect(view).toMatchObject({ allowed: true, botId: privateBot.id, chibiLink: true, chibiLinkAllowed: true, chibiLinkManaged: false });
  });

  it("lets Chibi ask the Private Bot from an ordinary chat and brings the answer back", async () => {
    plan[chibi.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { arguments: { bot_ids: [privateBot.id], request_key: "agenda", message: SECRET_ASK } },
      ],
      reply: "Asked Sunny",
      resumeReply: "Sunny says the afternoon is booked",
    };
    plan[privateBot.id] = { reply: SECRET_REPLY };
    const turns = await turn(chibi, "Ask my Private Bot what my afternoon looks like.");
    expect(turns.map((entry) => entry.botId)).toEqual([chibi.id, privateBot.id, chibi.id]);

    // Chibi's list_bots names the Private Bot by name and id only.
    const listed = toolResult(turns[0], "list_bots").result.content[0].text as string;
    expect(listed).toContain(privateBot.id);
    expect(listed).toContain("This person's Private Bot");
    expect(listed).toContain(writer.id);
    expect(listed).not.toContain("Keep my family plans");
    expect(coordinateResult(turns[0]).result.isError).toBeFalsy();
    // Each side is told about the other, and the Private Bot stays off Chibi's roster.
    expect(turns[0].system).toContain(`this person's Private Bot, Sunny [id: ${privateBot.id}]`);
    expect(turns[0].system).toContain("private memory are not yours to search");
    expect(turns[0].system).not.toContain("[TEAM ROSTER]\n- Sunny");
    expect(turns[1].system).toContain("You can talk with Chibi");
    expect(turns[1].system).not.toContain("you cannot contact Chibi");
    expect(JSON.stringify(turns[1].prompt)).toContain(SECRET_ASK);

    // Chibi's message landed in a Private Bot thread; the answer came back to Chibi.
    const node = nodes().find((entry) => entry.botId === privateBot.id);
    expect(node).toMatchObject({ status: "completed" });
    const bots = (await get("/api/bots")).bots as any[];
    expect(bots.find((bot) => bot.id === privateBot.id).tasks.map((task: any) => task.threadId)).toContain(node.threadId);
    expect(bots.find((bot) => bot.id === chibi.id).tasks.map((task: any) => task.threadId)).not.toContain(node.threadId);
    expect(JSON.stringify(turns[2].prompt)).toContain(SECRET_REPLY);
    expect((await messages(chibi.activeTaskId ?? chibi.threadId)).some((message) => message.text === "Sunny says the afternoon is booked")).toBe(true);

    // Audited with ids and counts, never the words.
    const rows = audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: "visibility",
      target: { kind: "bot", id: privateBot.id },
      actor: { kind: "bot", botId: chibi.id },
      after: { direction: "chibi-to-private", tool: "coordinate_bots", fromBotId: chibi.id, toBotId: privateBot.id, targetThreadId: node.threadId, characters: SECRET_ASK.length },
    });
    expect(auditText()).not.toContain(SECRET_ASK);
    expect(auditText()).not.toContain(SECRET_REPLY);
  }, 60_000);

  it("lets the Private Bot ask Chibi and brings Chibi's answer back to the person's private chat", async () => {
    plan[privateBot.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { arguments: { bot_ids: ["Chibi"], request_key: "standup", message: "When is the team stand-up today?" } },
      ],
      reply: "Asked Chibi",
      resumeReply: "Chibi says stand-up is at 10",
    };
    plan[chibi.id] = { reply: "Stand-up is at 10 AM" };
    const turns = await turn(privateBot, "Check with Chibi when stand-up is.");
    expect(turns.map((entry) => entry.botId)).toEqual([privateBot.id, chibi.id, privateBot.id]);
    // The Private Bot reaches Chibi and no one else.
    const listed = toolResult(turns[0], "list_bots").result.content[0].text as string;
    expect(listed).toContain(chibi.id);
    expect(listed).not.toContain(writer.id);
    expect(coordinateResult(turns[0]).result.isError).toBeFalsy();
    const node = nodes().find((entry) => entry.botId === chibi.id && entry.status === "completed");
    expect((await get("/api/bots")).bots.find((bot: any) => bot.id === chibi.id).tasks.map((task: any) => task.threadId)).toContain(node.threadId);
    expect(JSON.stringify(turns[2].prompt)).toContain("Stand-up is at 10 AM");
    expect(audit().at(-1)).toMatchObject({ actor: { kind: "bot", botId: privateBot.id }, after: { direction: "private-to-chibi", tool: "coordinate_bots", toBotId: chibi.id } });
  }, 60_000);

  it("keeps every other company bot walled off from the Private Bot, both ways", async () => {
    plan[privateBot.id] = {
      steps: [{ expectError: true, arguments: { bot_ids: [writer.id], request_key: "writer", message: "Draft my letter." } }],
      reply: "Refused",
    };
    const mine = await turn(privateBot, "Ask Writer to draft my letter.");
    expect(mine.map((entry) => entry.botId)).toEqual([privateBot.id]);

    plan[writer.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { expectError: true, arguments: { bot_ids: [privateBot.id], request_key: "private", message: "What did the person say?" } },
      ],
      reply: "Refused",
    };
    const theirs = await turn(writer, "Ask the Private Bot something.");
    expect(theirs.map((entry) => entry.botId)).toEqual([writer.id]);
    expect(toolResult(theirs[0], "list_bots").result.content[0].text).not.toContain(privateBot.id);
    expect(audit().filter((row) => row.after.fromBotId === writer.id || row.after.toBotId === writer.id)).toEqual([]);
  }, 60_000);

  it("is a full wall again when the person turns the link off", async () => {
    expect((await api("/api/personal-bot/settings", { chibiLink: false }, "PUT"))).toMatchObject({ chibiLink: false });
    const audited = audit().length;
    plan[chibi.id] = {
      steps: [
        { tool: "list_bots", arguments: {} },
        { expectError: true, arguments: { bot_ids: [privateBot.id], request_key: "off", message: SECRET_ASK } },
      ],
      reply: "Refused",
    };
    const chibiTurn = await turn(chibi, "Ask my Private Bot again.");
    expect(chibiTurn.map((entry) => entry.botId)).toEqual([chibi.id]);
    expect(toolResult(chibiTurn[0], "list_bots").result.content[0].text).not.toContain(privateBot.id);
    expect(chibiTurn[0].system).not.toContain("Private Bot, Sunny");

    plan[privateBot.id] = {
      steps: [{ expectError: true, arguments: { bot_ids: [chibi.id], request_key: "off", message: "Hello Chibi" } }],
      reply: "Refused",
    };
    const privateTurn = await turn(privateBot, "Ask Chibi again.");
    expect(privateTurn.map((entry) => entry.botId)).toEqual([privateBot.id]);
    expect(privateTurn[0].system).toContain("you cannot contact Chibi");
    expect(privateTurn[0].system).toContain("Share with Chibi");
    expect(audit()).toHaveLength(audited);
    expect((await api("/api/personal-bot/settings", { chibiLink: true }, "PUT"))).toMatchObject({ chibiLink: true });
  }, 60_000);

  it("is off whatever the person chose while MDM says PrivateBotChibiLink: disabled", async () => {
    const prefs = join(session.info.dataDir, "managed-prefs.json");
    const before = JSON.parse(readFileSync(prefs, "utf8"));
    writeFileSync(prefs, JSON.stringify({ ...before, PrivateBotChibiLink: "disabled" }));
    try {
      expect(await get("/api/personal-bot")).toMatchObject({ allowed: true, chibiLink: true, chibiLinkAllowed: false, chibiLinkManaged: true });
      const refused = await fetch(`${session.info.url}/api/personal-bot/settings`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ chibiLink: true }),
      });
      expect(refused.status).toBe(403);
      expect((await refused.json() as { error: string }).error).toBe("Your organization keeps your Private Bot and Chibi apart on this Mac.");
      plan[chibi.id] = {
        steps: [{ expectError: true, arguments: { bot_ids: [privateBot.id], request_key: "mdm", message: SECRET_ASK } }],
        reply: "Refused",
      };
      expect((await turn(chibi, "Ask my Private Bot once more.")).map((entry) => entry.botId)).toEqual([chibi.id]);
    } finally {
      writeFileSync(prefs, JSON.stringify(before));
      expect(await get("/api/personal-bot")).toMatchObject({ chibiLinkAllowed: true, chibiLinkManaged: false });
    }
  }, 60_000);

  it("keeps the Private Bot out of Chibi's Primary Bot sweep", async () => {
    // Chibi's sweep reads the whole team for free; the Private Bot's threads,
    // including the ones Chibi's own asks opened, are never part of it.
    const swept = await api("/api/primary-bot/sweep", {});
    const view = await get("/api/primary-bot");
    const sweepThread = (await get("/api/bots")).bots.find((bot: any) => bot.id === chibi.id).tasks
      .find((task: any) => task.title === "Primary Bot sweeps");
    if (sweepThread) {
      const text = JSON.stringify(await messages(sweepThread.threadId));
      expect(text).not.toContain(privateBot.id);
      expect(text).not.toContain("Sunny");
    }
    expect(JSON.stringify({ swept, view })).not.toContain(privateBot.id);
  }, 60_000);
});
