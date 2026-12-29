// Box agent contract tests against a scripted fake of boat.dev's box HTTP
// API. The driver polls events + prompt status; the fake advances one poll
// per GET so we can assert message → tool → message order without sleeping.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import { recordEvents, type EventRecorder } from "../testing/events.ts";
import { BoxAgentDriver } from "./boxagent.ts";

const BOX = "box-1";
const PROMPT = "p1";

/** JSON Response helper for the in-process Box HTTP fake. */
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type Poll = { events: unknown[]; status?: { promptRun: { status: string; result?: string } } };

/** Stub fetch so each GET /events + /prompts pair advances one poll in `script`. */
function installFakeBox(script: Poll[]) {
  let i = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/me")) return json({ ok: true });
    if (method === "POST" && /\/boxes\/[^/]+\/prompt$/.test(url)) return json({ promptRun: { id: PROMPT } });
    if (method === "POST" && url.includes("/interrupt")) return json({ ok: true });
    if (url.includes("/events")) {
      const step = script[Math.min(i, script.length - 1)]!;
      i += 1;
      return json({ events: step.events });
    }
    if (url.includes(`/prompts/${PROMPT}`)) {
      const step = script[Math.min(Math.max(i - 1, 0), script.length - 1)]!;
      return json(step.status ?? { promptRun: { status: "running" } });
    }
    return json({ error: `unexpected ${method} ${url}` }, 404);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = previous;
  };
}

const computer = { boxId: BOX, token: "box-test-token" };

describe("BoxAgentDriver turns (fake API)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let restoreFetch: (() => void) | undefined;

  const create = async () => {
    instance = await BoxAgentDriver.create({
      instanceId: "box-test",
      displayName: "Box Test",
      environment: { BOX_TOKEN: "box-test-token" },
      enabled: true,
      config: { pollMs: 0 },
    });
    recorder = recordEvents(instance.adapter);
  };

  beforeEach(() => {
    ensureDirs();
  });

  afterEach(async () => {
    recorder?.stop();
    await instance?.dispose();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  it("flushes prefix-grown text before a tool, then the tail at settle", async () => {
    restoreFetch = installFakeBox([
      {
        events: [{ id: "e1", type: "response", text: "hel" }],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "hel" },
          { id: "e2", type: "tool", title: "run" },
        ],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "hel" },
          { id: "e2", type: "tool", title: "run" },
          { id: "e3", type: "response", text: "hello there" },
        ],
        status: { promptRun: { status: "finished", result: "hello there" } },
      },
    ]);
    await create();
    await instance.adapter.sendTurn({ threadId: "t-prefix", text: "go", integrations: { computer } });
    await recorder.until((e) => e.type === "turn.completed");

    const texts = recorder.events
      .filter((e) => e.type === "item.completed" && (e as { itemType: string }).itemType === "assistant_text")
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["hel", "lo there"]);
  });

  it("keeps a non-prefix response after a flush instead of slicing it away", async () => {
    restoreFetch = installFakeBox([
      {
        events: [{ id: "e1", type: "response", text: "before" }],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "before" },
          { id: "e2", type: "tool", title: "run" },
        ],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "before" },
          { id: "e2", type: "tool", title: "run" },
          { id: "e3", type: "response", text: "after" },
        ],
        status: { promptRun: { status: "finished", result: "after" } },
      },
    ]);
    await create();
    await instance.adapter.sendTurn({ threadId: "t-nonprefix", text: "go", integrations: { computer } });
    await recorder.until((e) => e.type === "turn.completed");

    const types = recorder.events.map((e) => e.type);
    expect(types).toEqual([
      "turn.started",
      "session.started",
      "content.delta",
      "item.completed", // before
      "item.started",
      "content.delta",
      "item.completed", // after — must not be sliced to ""
      "turn.completed",
    ]);
    const texts = recorder.events
      .filter((e) => e.type === "item.completed" && (e as { itemType: string }).itemType === "assistant_text")
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["before", "after"]);
  });

  it("ingests a non-prefix prompt result when events already set lastText", async () => {
    restoreFetch = installFakeBox([
      {
        events: [{ id: "e1", type: "response", text: "before" }],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "before" },
          { id: "e2", type: "tool", title: "run" },
        ],
        status: { promptRun: { status: "running" } },
      },
      {
        events: [
          { id: "e1", type: "response", text: "before" },
          { id: "e2", type: "tool", title: "run" },
        ],
        status: { promptRun: { status: "finished", result: "done" } },
      },
    ]);
    await create();
    await instance.adapter.sendTurn({ threadId: "t-status", text: "go", integrations: { computer } });
    await recorder.until((e) => e.type === "turn.completed");

    const texts = recorder.events
      .filter((e) => e.type === "item.completed" && (e as { itemType: string }).itemType === "assistant_text")
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["before", "done"]);
  });

  it("flushes pending assistant text when the turn is interrupted", async () => {
    restoreFetch = installFakeBox([
      {
        events: [{ id: "e1", type: "response", text: "half" }],
        status: { promptRun: { status: "running" } },
      },
    ]);
    await create();
    await instance.adapter.sendTurn({ threadId: "t-cancel", text: "go", integrations: { computer } });
    await recorder.until((e) => e.type === "content.delta");
    await instance.adapter.interruptTurn("t-cancel");
    const done = await recorder.until((e) => e.type === "turn.completed");
    expect(done).toMatchObject({ ok: false, stopReason: "interrupted" });
    const assistantIndex = recorder.events.findIndex(
      (event) => event.type === "item.completed" && (event as { itemType: string }).itemType === "assistant_text",
    );
    expect(assistantIndex).toBeLessThan(recorder.events.indexOf(done));
    const texts = recorder.events
      .filter((e) => e.type === "item.completed" && (e as { itemType: string }).itemType === "assistant_text")
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["half"]);
  });
});

type PollReply = { status: number } | "network" | Poll;

/**
 * Stub fetch where each poll round (one GET /events, then one GET /prompts)
 * answers from `rounds`, holding the last entry. A `{ status }` entry is an
 * HTTP error on both poll endpoints; "network" is a failed fetch. Counts poll
 * requests so a test can prove the loop is bounded.
 */
function installPollingBox(rounds: PollReply[]) {
  let round = 0;
  let pollRequests = 0;
  const previous = globalThis.fetch;
  const answer = (step: PollReply) => {
    if (step === "network") throw new TypeError("fetch failed");
    if ("status" in step && !("events" in step)) return json({ error: `box HTTP ${step.status}` }, step.status);
    return null;
  };
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (url.includes("/provider-models")) return json({});
    if (url.endsWith("/me")) return json({ ok: true });
    if (method === "POST" && /\/boxes\/[^/]+\/prompt$/.test(url)) return json({ promptRun: { id: PROMPT } });
    if (method === "POST" && url.includes("/interrupt")) return json({ ok: true });
    if (url.includes("/events")) {
      pollRequests += 1;
      const step = rounds[Math.min(round, rounds.length - 1)]!;
      round += 1;
      const failed = answer(step);
      if (failed) return failed;
      return json({ events: (step as Poll).events });
    }
    if (url.includes(`/prompts/${PROMPT}`)) {
      pollRequests += 1;
      const step = rounds[Math.min(Math.max(round - 1, 0), rounds.length - 1)]!;
      const failed = answer(step);
      if (failed) return failed;
      return json((step as Poll).status ?? { promptRun: { status: "running" } });
    }
    return json({ error: `unexpected ${method} ${url}` }, 404);
  }) as typeof fetch;
  return {
    pollRequests: () => pollRequests,
    restore: () => {
      globalThis.fetch = previous;
    },
  };
}

const running: Poll = { events: [], status: { promptRun: { status: "running" } } };
const finished: Poll = {
  events: [{ id: "e1", type: "response", text: "all done" }],
  status: { promptRun: { status: "finished", result: "all done" } },
};

describe("BoxAgentDriver poll failures (fake API)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let restoreFetch: (() => void) | undefined;

  const create = async () => {
    instance = await BoxAgentDriver.create({
      instanceId: "box-test",
      displayName: "Box Test",
      environment: { BOX_TOKEN: "box-test-token" },
      enabled: true,
      config: { pollMs: 0 },
    });
    recorder = recordEvents(instance.adapter);
  };

  beforeEach(() => {
    ensureDirs();
  });

  afterEach(async () => {
    recorder?.stop();
    await instance?.dispose();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  for (const status of [401, 403, 404]) {
    it(`fails the turn at once on a permanent HTTP ${status} poll response`, async () => {
      const fake = installPollingBox([{ status }]);
      restoreFetch = fake.restore;
      await create();
      await instance.adapter.sendTurn({ threadId: `t-${status}`, text: "go", integrations: { computer } });
      const error = await recorder.until((e) => e.type === "runtime.error", 3000);
      expect((error as { message: string }).message).toContain(String(status));
      const done = await recorder.until((e) => e.type === "turn.completed", 3000);
      expect(done).toMatchObject({ ok: false, stopReason: "error" });
      // one poll round at most: the events GET that failed, and nothing after
      expect(fake.pollRequests()).toBeLessThanOrEqual(2);
      expect(instance.adapter.hasSession(`t-${status}`)).toBe(false);
    });
  }

  it("keeps polling through transient 408 and 429 responses", async () => {
    const fake = installPollingBox([{ status: 408 }, { status: 429 }, finished]);
    restoreFetch = fake.restore;
    await create();
    await instance.adapter.sendTurn({ threadId: "t-transient-4xx", text: "go", integrations: { computer } });
    const done = await recorder.until((e) => e.type === "turn.completed", 8000);
    expect(done).toMatchObject({ ok: true });
    expect(recorder.events.some((e) => e.type === "runtime.error")).toBe(false);
  });

  it("recovers after transient 5xx and network poll errors", async () => {
    const fake = installPollingBox([{ status: 503 }, "network", { status: 500 }, running, finished]);
    restoreFetch = fake.restore;
    await create();
    await instance.adapter.sendTurn({ threadId: "t-recover", text: "go", integrations: { computer } });
    const done = await recorder.until((e) => e.type === "turn.completed", 8000);
    expect(done).toMatchObject({ ok: true });
    expect(recorder.events.some((e) => e.type === "runtime.error")).toBe(false);
    const texts = recorder.events
      .filter((e) => e.type === "item.completed" && (e as { itemType: string }).itemType === "assistant_text")
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["all done"]);
  });

  it("backs off instead of hammering the box while poll errors persist", async () => {
    const fake = installPollingBox([{ status: 503 }]);
    restoreFetch = fake.restore;
    await create();
    await instance.adapter.sendTurn({ threadId: "t-backoff", text: "go", integrations: { computer } });
    await new Promise((r) => setTimeout(r, 1500));
    // unthrottled with pollMs 0 this makes thousands of requests in 1.5s
    expect(fake.pollRequests()).toBeLessThan(30);
    expect(recorder.events.some((e) => e.type === "turn.completed")).toBe(false);
    await instance.adapter.interruptTurn("t-backoff");
    const done = await recorder.until((e) => e.type === "turn.completed", 3000);
    expect(done).toMatchObject({ ok: false, stopReason: "interrupted" });
  });
});
