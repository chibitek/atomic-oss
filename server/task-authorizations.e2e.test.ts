// Approval handoff regression, Atomic Engineering, 2026-12-04.
// Run with vitest; the server and scripted engine use disposable data only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { RoomHandoff } from "./room-handoffs.ts";

it("automatically carries the user's request through two bots and resumes the coordinator", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const url = session.info.url;
  type Bot = { id: string; threadId: string; builtin?: string };
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]);
  try {
    const response = await fetch(url + "/api/config", { method: "PATCH", headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ features: { allBotCollaboration: true } }) });
    expect(response.ok).toBe(true);
    const { bots } = await (await fetch(url + "/api/bots")).json() as { bots: Bot[] };
    const chief = bots.find(bot => bot.builtin === "chibi")!;
    const { bot: first } = await cli("new-bot", "--name", "Engineer") as { bot: Bot };
    const { bot: second } = await cli("new-bot", "--name", "Reviewer") as { bot: Bot };
    writeFileSync(join(session.info.dataDir, "room-plan.json"), JSON.stringify({
      [chief.id]: { steps: [{ arguments: { bot_ids: [first.id], request_key: "implement", message: "Implement the approved change" } }],
        reply: "Assigned", resumeReply: "Verified the completed change" },
      [first.id]: { steps: [{ arguments: { bot_ids: [second.id], request_key: "review", message: "Review the same approved change" } }],
        reply: "Review requested", resumeReply: "Implementation verified" },
      [second.id]: { reply: "Review passed" },
    }));
    await cli("send", "--bot", chief.id, "--task", chief.threadId, "--text", "Implement the agreed change, test it and ship it.");
    const nodes = () => JSON.parse(readFileSync(join(session.info.dataDir, "room-handoffs.json"), "utf8")) as RoomHandoff[];
    await expect.poll(() => {
      try { return nodes().filter(node => node.parentId && node.status === "completed").length; } catch { return 0; }
    }, { timeout: 30_000 }).toBe(2);
    const children = nodes().filter(node => node.parentId);
    expect(children.map(node => node.botId).sort()).toEqual([first.id, second.id].sort());
    for (const child of children) expect(child.authorizations).toEqual([
      expect.objectContaining({ text: "Implement the agreed change, test it and ship it.", conversationBotName: "Chibi" }),
    ]);
    expect(children[0]!.authorizations).toEqual(children[1]!.authorizations);
    await expect.poll(async () => {
      const body = await (await fetch(url + `/api/threads/${chief.threadId}/messages`)).json() as { messages: { text?: string }[] };
      return body.messages.some(message => message.text === "Verified the completed change");
    }, { timeout: 15_000 }).toBe(true);
  } finally { await session.close(); }
}, 60_000);
