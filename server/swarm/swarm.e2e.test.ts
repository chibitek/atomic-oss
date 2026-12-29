// A swarm on a real server with the scripted engine: the bot's tool proposes, only a person's press starts it, the parts
// run in threads of their own, and one result lands in the chat.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import type { SwarmCardData, SwarmPartRow } from "../../shared/swarm.ts";
import { launchVerificationServer, runControlOmb } from "../../scripts/control-omb.ts";

type Card = SwarmCardData;
type Line = { role: string; text?: string; swarm?: Card };
type Task = { title: string; unread?: boolean; readyResult?: unknown };
type NewBot = { bot: { id: string; activeTaskId: string } };

const PARTS = ["Acme", "Globex", "Initech"];

it("previews, runs only on Run, and writes one merged result", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const url = session.info.url;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json().catch(() => ({})) as ReturnType<typeof JSON.parse> };
  };
  try {
    const bot = (await runControlOmb(["new-bot", "--name", "Researcher"], { env: { OPENMAUSBOT_URL: url } }) as NewBot).bot;
    const planPath = join(session.info.dataDir, "room-plan.json");
    const swarmCall = (task: string, list: string[]) => [{ tool: "swarm", arguments: { task, instructions: "Find when it was founded.", items: list } }];
    writeFileSync(planPath, JSON.stringify({ [bot.id]: { script: [
      { key: "MERGE", match: ["The swarm you ran"], reply: "MERGED: Acme, Globex and Initech." },
      ...PARTS.map((name) => ({ key: `PART-${name}`, match: [`This part: ${name}`], reply: `${name} was founded in 1990.` })),
      { key: "SLASH", match: ["The person used /swarm for this request", "SLASH-JOB"], steps: swarmCall("Slash task", ["One", "Two"]), reply: "Press Run." },
      { key: "PROPOSE", match: ["SWARM-JOB"], steps: swarmCall("Research companies", PARTS), reply: "Press Run to start." },
    ] } }));
    const played = () => existsSync(`${planPath}.evidence.jsonl`) ? readFileSync(`${planPath}.evidence.jsonl`, "utf8") : "";
    const lines = async () => (await call("GET", `/api/threads/${bot.activeTaskId}/messages?limit=200`)).body.messages as Line[];
    const cards = async () => (await lines()).filter((message) => message.swarm).map((message) => message.swarm!);
    const tasks = async () => (await call("GET", "/api/bots")).body.bots.find((one: { id: string }) => one.id === bot.id).tasks as Task[];
    const send = (text: string) => call("POST", `/api/bots/${bot.id}/messages`, { text, threadId: bot.activeTaskId });

    await send("SWARM-JOB: research these three");
    await expect.poll(async () => (await cards())[0]?.phase, { timeout: 20_000 }).toBe("preview");
    const preview = (await cards())[0];
    expect(preview).toMatchObject({ total: 3, requested: 3, counts: { queued: 3 }, sample: PARTS });
    expect(played()).not.toContain("PART-");
    const before = (await tasks()).length;

    expect((await call("POST", `/api/swarms/${preview.swarmId}/run`, {})).body).toMatchObject({ total: 3 });
    expect((await call("POST", `/api/swarms/${preview.swarmId}/run`, {})).status).toBe(409);
    await expect.poll(async () => (await cards())[0]?.phase, { timeout: 40_000 }).toBe("done");

    expect((await call("GET", `/api/swarms/${preview.swarmId}`)).body.parts.map((row: SwarmPartRow) => row.status)).toEqual(["done", "done", "done"]);
    const after = await tasks();
    expect(after).toHaveLength(before + 3);
    expect(after.filter((task) => PARTS.includes(task.title) && (task.unread || task.readyResult))).toHaveLength(0);
    const replies = (await lines()).filter((message) => message.role === "bot").map((message) => message.text);
    expect(replies).toContain("MERGED: Acme, Globex and Initech.");
    expect(replies.some((text) => text?.includes("founded in 1990"))).toBe(false);

    await send("/swarm SLASH-JOB: two parts");
    await expect.poll(async () => (await cards()).length, { timeout: 20_000 }).toBe(2);
    expect((await cards())[1]).toMatchObject({ phase: "preview", total: 2, task: "Slash task" });
    expect((await lines()).some((message) => message.role === "user" && message.text === "/swarm SLASH-JOB: two parts")).toBe(true);
    expect((await call("POST", `/api/swarms/${(await cards())[1].swarmId}/cancel`, {})).body).toMatchObject({ phase: "cancelled" });
    expect((await call("GET", "/api/swarms/none")).status).toBe(404);

    expect((await call("PATCH", "/api/config", { threads: { swarmParallel: 2 } })).body.threads).toMatchObject({ swarmParallel: 2 });
    expect((await call("PATCH", "/api/config", { threads: { swarmParallel: null } })).body.threads).not.toHaveProperty("swarmParallel");
  } finally {
    await session.close();
  }
}, 120_000);

it("holds the parts of a paused bot and finishes them once it is resumed", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const url = session.info.url;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return await response.json().catch(() => ({})) as ReturnType<typeof JSON.parse>;
  };
  try {
    const bot = (await runControlOmb(["new-bot", "--name", "Researcher"], { env: { OPENMAUSBOT_URL: url } }) as NewBot).bot;
    const gateFile = join(session.info.dataDir, "gate");
    writeFileSync(join(session.info.dataDir, "room-plan.json"), JSON.stringify({ [bot.id]: { script: [
      { key: "MERGE", match: ["The swarm you ran"], reply: "MERGED." },
      { key: "PART", match: ["This part:"], reply: "Found it.", gateFile },
      { key: "PROPOSE", match: ["SWARM-JOB"], steps: [{ tool: "swarm", arguments: { task: "Research", instructions: "Look.", items: ["One", "Two"] } }], reply: "Press Run." },
    ] } }));
    const card = async () => ((await call("GET", `/api/threads/${bot.activeTaskId}/messages?limit=200`)).messages as Line[]).find((message) => message.swarm)?.swarm as Card;
    await call("POST", `/api/bots/${bot.id}/messages`, { text: "SWARM-JOB", threadId: bot.activeTaskId });
    await expect.poll(async () => (await card())?.phase, { timeout: 20_000 }).toBe("preview");
    const { swarmId } = await card();
    await call("POST", `/api/swarms/${swarmId}/run`, {});
    await expect.poll(async () => (await card()).counts.running, { timeout: 20_000 }).toBeGreaterThan(0);

    await call("POST", "/api/paused", { kind: "bot", id: bot.id, paused: true });
    await expect.poll(async () => (await card()).counts, { timeout: 20_000 }).toMatchObject({ queued: 2, running: 0, failed: 0 });
    writeFileSync(gateFile, "");
    await call("POST", "/api/paused", { kind: "bot", id: bot.id, paused: false });
    await expect.poll(async () => (await card()).phase, { timeout: 30_000 }).toBe("done");
    expect(await card()).toMatchObject({ counts: { done: 2, failed: 0 } });
  } finally {
    await session.close();
  }
}, 120_000);
