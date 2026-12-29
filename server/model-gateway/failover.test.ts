import { describe, expect, it } from "vitest";

import { failsOver, firstAnswer, GatewayRests } from "./failover.ts";

describe("failing over before the first byte", () => {
  it("fails over on limits, sign-in, missing model and server errors, not on a bad request", () => {
    for (const status of [401, 402, 403, 404, 409, 422, 429, 500, 503]) expect(failsOver(status, "")).toBe(true);
    expect(failsOver(400, "invalid tool schema")).toBe(false);
    expect(failsOver(400, "You've hit your usage limit")).toBe(true);
  });

  it("returns the first model that answers and rests the one at its limit", async () => {
    let now = 0;
    const rests = new GatewayRests(() => now);
    const sent: string[] = [];
    const answer = await firstAnswer(["a", "b", "c"], async (model) => {
      sent.push(model);
      if (model === "a") return new Response("limit", { status: 429 });
      if (model === "b") throw new Error("connect ECONNREFUSED");
      return new Response("ok", { status: 200 });
    }, rests);
    expect(answer).toMatchObject({ ok: true, model: "c", failovers: ["a", "b"] });
    expect(sent).toEqual(["a", "b", "c"]);
    expect(rests.resting("a")).toBe(true);
    now += 11 * 60_000;
    expect(rests.resting("a")).toBe(false);
  });

  it("hands a plain request error straight back instead of trying other models", async () => {
    const answer = await firstAnswer(["a", "b"], async () => new Response('{"error":"bad"}', { status: 400 }));
    expect(answer.ok && answer.model).toBe("a");
    expect(answer.ok && answer.response.status).toBe(400);
  });

  it("stops with one plain error when the list ends", async () => {
    const answer = await firstAnswer(["a"], async () => new Response("", { status: 503 }));
    expect(answer).toMatchObject({ ok: false, status: 503, failovers: ["a"] });
  });
});
