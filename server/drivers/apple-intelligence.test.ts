import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { IntelligenceAvailability, IntelligenceClient, IntelligenceRequest } from "../apple-intelligence.ts";
import type { RuntimeEvent } from "../contracts.ts";
import { resolveLadder } from "../engine-tiers.ts";
import { engineOptions, type EngineCandidate } from "../harness-import/engine-policy.ts";
import { selectDefaultModelSelection } from "../default-model-selection.ts";
import { onDeviceFleet } from "../engine-platform-fleet.ts";
import { createModelLevels } from "../model-levels/index.ts";
import {
  APPLE_ON_DEVICE_MODEL, INPUT_TOKEN_BUDGET, availabilitySnapshot, createAppleIntelligenceInstance, estimateTokens, inputBudget, shapeRequest,
} from "./apple-intelligence.ts";

const words = (count: number, word = "word") => Array.from({ length: count }, () => word).join(" ");

describe("request shaping", () => {
  it("sends the instructions and the new message as they are when they fit", () => {
    expect(shapeRequest({ system: "Be kind.", text: "Hello" })).toEqual({ instructions: "Be kind.", prompt: "Hello", maxTokens: 1500, dropped: 0 });
  });

  it("keeps the newest messages that fit and drops the oldest first", () => {
    const transcript = Array.from({ length: 40 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const, text: `m${index} ${words(200)}`,
    }));
    const shaped = shapeRequest({ system: "Be kind.", transcript, text: "latest" });
    expect(shaped.dropped).toBeGreaterThan(0);
    expect(shaped.prompt).toContain("m39 ");
    expect(shaped.prompt).not.toContain("m0 ");
    expect(shaped.prompt.endsWith("\n\nUser: latest\n\nAssistant:")).toBe(true);
    const kept = 40 - shaped.dropped;
    expect(shaped.prompt).toContain(`m${40 - kept} `);
    expect(shaped.prompt).not.toContain(`m${39 - kept} `);
    expect(estimateTokens(shaped.instructions) + estimateTokens(shaped.prompt)).toBeLessThanOrEqual(INPUT_TOKEN_BUDGET);
  });

  it("caps long instructions at half the budget and a huge message at what is left", () => {
    const shaped = shapeRequest({ system: words(20_000), transcript: [{ role: "user", text: "old" }], text: words(20_000, "big") });
    expect(estimateTokens(shaped.instructions)).toBeLessThanOrEqual(INPUT_TOKEN_BUDGET / 2);
    expect(shaped.dropped).toBe(1);
    expect(estimateTokens(shaped.instructions) + estimateTokens(shaped.prompt)).toBeLessThanOrEqual(INPUT_TOKEN_BUDGET);
  });

  it("shrinks the budget for a smaller context", () => {
    expect(inputBudget(8192)).toBe(INPUT_TOKEN_BUDGET);
    expect(inputBudget(4096)).toBe(4096 - 1500 - 200);
    expect(inputBudget(0)).toBe(INPUT_TOKEN_BUDGET);
  });
});

describe("availability snapshot", () => {
  it("is signed in when Apple Intelligence is on", () => {
    expect(availabilitySnapshot({ available: true, contextSize: 8192 })).toEqual({ state: "available", authenticated: true, version: null });
  });

  it("tells the person to turn it on when it is off", () => {
    expect(availabilitySnapshot({ available: false, reason: "not-enabled", contextSize: 8192 })).toEqual({
      state: "unavailable", reason: "Turn on Apple Intelligence in System Settings → Apple Intelligence & Siri.",
    });
  });
});

function fakeClient(availability: IntelligenceAvailability, reply = "Hi there") {
  const requests: IntelligenceRequest[] = [];
  const client: IntelligenceClient = {
    availability: async () => availability,
    respond: async (request) => { requests.push(request); return reply; },
    stream: async (request, onDelta) => {
      requests.push(request);
      for (const part of [reply.slice(0, 2), reply.slice(2)]) onDelta(part);
      return reply;
    },
    dispose: () => {},
  };
  return { client, requests };
}

describe("Apple Intelligence engine", () => {
  const input = { instanceId: "appleIntelligence", displayName: undefined, enabled: true };

  it("is a chat-only engine with one model", async () => {
    const { client } = fakeClient({ available: true, contextSize: 8192 });
    const instance = createAppleIntelligenceInstance(input, { client });
    expect(instance.adapter.capabilities).toEqual({ sessionModelSwitch: "unsupported", chatOnly: true });
    expect(instance.models.default).toBe(APPLE_ON_DEVICE_MODEL);
    expect(await instance.snapshot()).toMatchObject({ state: "available", authenticated: true });
  });

  it("streams a turn and completes it", async () => {
    const { client, requests } = fakeClient({ available: true, contextSize: 8192 });
    const instance = createAppleIntelligenceInstance(input, { client });
    const events: RuntimeEvent[] = [];
    instance.adapter.onEvent((event) => events.push(event));
    await instance.adapter.sendTurn({ threadId: "t1", text: "Hello", system: "Be kind." });
    await expect.poll(() => events.some((event) => event.type === "turn.completed")).toBe(true);
    expect(events.map((event) => event.type)).toEqual(
      ["turn.started", "session.started", "content.delta", "content.delta", "item.completed", "turn.completed"]);
    expect(events.at(-1)).toMatchObject({ ok: true });
    expect(requests[0]).toMatchObject({ instructions: "Be kind.", prompt: "Hello" });
  });

  it("refuses a turn while Apple Intelligence is off", async () => {
    const { client } = fakeClient({ available: false, reason: "not-enabled", contextSize: 0 });
    const instance = createAppleIntelligenceInstance(input, { client });
    await expect(instance.adapter.sendTurn({ threadId: "t1", text: "Hello" })).rejects.toThrow("Turn on Apple Intelligence");
    await expect(instance.generateText!("title?")).rejects.toThrow("Turn on Apple Intelligence");
  });
});

describe("placement", () => {
  const apple: EngineCandidate = {
    instanceId: "appleIntelligence", driverKind: "appleIntelligence", displayName: "Apple Intelligence",
    snapshot: { state: "available", authenticated: true },
    models: { default: APPLE_ON_DEVICE_MODEL, options: [{ id: APPLE_ON_DEVICE_MODEL, label: "Apple" }] },
    capabilities: { chatOnly: true },
  };

  it("is never taken by a tier, automatic engine choice or the workspace default", () => {
    const stored = { instanceId: "claude", model: "x" };
    for (const needsDelegation of [false, true]) {
      const resolution = resolveLadder([{ engine: "appleIntelligence" }], stored, { candidates: [apple], needsDelegation });
      expect(resolution.choice).toBeUndefined();
      expect(resolution.skipped).toEqual([{ step: 0, instanceId: "appleIntelligence", reason: "chat-only", band: "subscription" }]);
    }
    expect(engineOptions([apple])).toEqual([]);
    expect(selectDefaultModelSelection([apple])).toEqual({ instanceId: "", model: "" });
  });

  it("joins the fleet only on Apple silicon Macs", () => {
    expect(Object.keys(onDeviceFleet("darwin", "arm64"))).toEqual(["appleIntelligence"]);
    expect(onDeviceFleet("darwin", "x64")).toEqual({});
    expect(onDeviceFleet("linux", "arm64")).toEqual({});
  });

  it("is graded Añejo, as a local model", () => {
    const levels = createModelLevels({ dataDir: mkdtempSync(join(tmpdir(), "atomic-levels-")), log: () => {}, apiKey: () => undefined,
      fetch: async () => { throw new Error("offline"); } });
    expect(levels.classOf("appleIntelligence", APPLE_ON_DEVICE_MODEL)).toEqual({ modelClass: "Añejo", source: "default", local: true });
    expect(levels.graded().find((model) => model.id === "apple-on-device")?.modelClass.modelClass).toBe("Añejo");
  });
});
