// A room's shared plan on a real server: one bot writes it with the mounted tool, and the next bot starts with it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

type Turn = { botId: string; threadId: string; system: string; prompt: unknown; evidence: Array<{ result: { tools: Array<{ name: string }> } }> };

it("keeps a room's plan through the mounted tool and gives it to the next bot", async () => {
  const fixture = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const url = fixture.info.url;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json() as ReturnType<typeof JSON.parse>;
    expect(response.ok, JSON.stringify(result)).toBe(true);
    return result;
  };
  const planPath = join(fixture.info.dataDir, "room-plan.json");
  const turns = (): Turn[] => existsSync(`${planPath}.evidence.jsonl`) ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  try {
    const newBot = async (name: string) => (await runControlOmb(["new-bot", "--name", name, "--url", url]) as { bot: { id: string; activeTaskId: string } }).bot;
    const lead = await newBot("Lead");
    const peer = await newBot("Peer");
    const { group } = await api("POST", "/api/groups", { name: "Plan room", memberIds: [lead.id, peer.id] });
    await api("PATCH", `/api/groups/${group.id}/setup`, { action: "complete", bulletin: "", defaultResponder: { kind: "member", botId: lead.id } });
    const step = (args: Record<string, unknown>, expectError?: boolean) => ({ tool: "room_plan", arguments: args, expectError });
    writeFileSync(planPath, JSON.stringify({
      [lead.id]: { steps: [
        step({ action: "write", slug: "goal", title: "Goal", content: "Ship the fixture." }),
        step({ action: "summary", summary: "The room ships a shared written plan.", base_revision: "" }),
        step({ action: "write", slug: "goal", title: "Goal", content: "Overwrite.", base_revision: "stale" }, true),
      ], reply: "Planned." },
      [peer.id]: { steps: [step({ action: "read", slug: "goal" })], reply: "Read it." },
    }));
    await api("POST", `/api/groups/${group.id}/messages`, { text: "@Lead start the plan" });
    await expect.poll(() => turns().some((turn) => turn.botId === lead.id), { timeout: 30_000 }).toBe(true);
    const idle = () => expect.poll(async () => (await api("GET", "/api/bots")).bots.every((bot: { busy?: boolean }) => !bot.busy), { timeout: 20_000 }).toBe(true);
    await idle();
    await api("POST", `/api/groups/${group.id}/messages`, { text: "@Peer pick it up" });
    await expect.poll(() => turns().some((turn) => turn.botId === peer.id), { timeout: 30_000 }).toBe(true);
    await idle();

    const read = turns().find((turn) => turn.botId === peer.id)!;
    const context = `${read.system}${JSON.stringify(read.prompt)}`;
    expect(context).toContain("The room ships a shared written plan.");
    expect(context).toContain("Goal [goal]");
    expect(JSON.stringify(read.evidence)).toContain("Ship the fixture.");

    const names = (turn: Turn | undefined) => turn!.evidence[0]!.result.tools.map((tool: { name: string }) => tool.name);
    expect(names(read)).toContain("room_plan");
    writeFileSync(planPath, JSON.stringify({ [peer.id]: { reply: "Hello." } }));
    await api("POST", `/api/bots/${peer.id}/messages`, { text: "A direct chat", threadId: peer.activeTaskId });
    await expect.poll(() => turns().some((turn) => turn.threadId === peer.activeTaskId), { timeout: 20_000 }).toBe(true);
    expect(names(turns().find((turn) => turn.threadId === peer.activeTaskId))).not.toContain("room_plan");
  } finally {
    await fixture.close();
  }
}, 120_000);
