import { expect, it, vi } from "vitest";

import type { SwarmManager } from "../swarm/manager.ts";
import { expandSwarmTurnText } from "../swarm/command.ts";
import { callSwarmTool } from "../swarm/tool.ts";
import { createSwarmRoutes, proposeSwarm } from "./swarm.ts";
import { PASS } from "./table.ts";

const manager = () => ({
  owner: vi.fn((id: string) => (id === "s1" ? { botId: "bot", threadId: "chat" } : null)),
  view: vi.fn(() => ({ swarmId: "s1" })), run: vi.fn(() => ({ phase: "running" })), cancel: vi.fn(), retryFailed: vi.fn(), edit: vi.fn(() => ({ phase: "preview" })),
  propose: vi.fn((input: unknown) => ({ total: 2, requested: 2, parallel: 2, input })),
});
async function hit(over: { bot?: boolean; sees?: boolean; refusal?: string } = {}, path = "/api/swarms/s1/run", method = "POST", body: unknown = {}) {
  const swarm = manager();
  let answer: { status: number; body: unknown } | undefined;
  const result = await createSwarmRoutes({ swarm: swarm as unknown as SwarmManager, fromBot: () => over.bot ?? false, sees: () => over.sees ?? true, refusal: () => over.refusal ?? null })(
    { req: {}, res: {}, path, method, auth: {}, json: (_res: unknown, status: number, value: unknown) => { answer = { status, body: value }; }, readBody: async () => body } as never);
  return { swarm, answer, result };
}

it("lets a person run a swarm, and nobody else", async () => {
  expect((await hit()).answer).toMatchObject({ status: 200 });
  for (const over of [{ bot: true }, { refusal: "Only the person who started this." }]) {
    const { swarm, answer } = await hit(over);
    expect(answer!.status).toBe(403);
    expect(swarm.run).not.toHaveBeenCalled();
  }
});

it("hides a swarm from someone who cannot see its chat, and passes on other paths", async () => {
  expect((await hit({ sees: false }, "/api/swarms/s1", "GET")).answer!.status).toBe(404);
  expect((await hit({}, "/api/swarms/other", "GET")).answer!.status).toBe(404);
  expect((await hit({}, "/api/swarms/s1", "DELETE")).answer!.status).toBe(405);
  expect((await hit({}, "/api/bots", "GET")).result).toBe(PASS);
});

it("takes an edit that fits and refuses one that does not", async () => {
  expect((await hit({}, "/api/swarms/s1/edit", "POST", { items: ["a", "b"] })).answer!.status).toBe(200);
  expect((await hit({}, "/api/swarms/s1/edit", "POST", { phase: "running" })).answer!.status).toBe(400);
});

it("lets a bot propose only for a person's own request in its own chat", () => {
  const body = { task: "t", instructions: "i", items: ["a", "b"] };
  const source = { botId: "bot", threadId: "chat", room: false, personAsked: true };
  const swarm = manager() as unknown as SwarmManager;
  expect(proposeSwarm(swarm, source, body).status).toBe(201);
  expect(proposeSwarm(swarm, { ...source, room: true }, body).status).toBe(403);
  expect(proposeSwarm(swarm, { ...source, personAsked: false }, body).status).toBe(403);
  expect(proposeSwarm(swarm, source, { task: "t" }).status).toBe(400);
});

it("tells the bot that nothing runs until Run", async () => {
  const answer = await callSwarmTool({ task: "t", instructions: "i", items: ["a", "b"] }, async () => ({ total: 2, requested: 5, parallel: 2 }));
  expect(answer.text).toContain("Nothing runs until the person presses Run");
  expect(answer.text).toContain("Only the first 2 of the 5");
  expect((await callSwarmTool({ task: "t" }, async () => ({}))).isError).toBe(true);
});

it("rewrites /swarm for the bot and leaves other text alone", () => {
  expect(expandSwarmTurnText("/swarm check these")).toContain("check these");
  expect(expandSwarmTurnText("/swarm")).toContain("without a request");
  expect(expandSwarmTurnText("/swarming bees")).toBe("/swarming bees");
});
