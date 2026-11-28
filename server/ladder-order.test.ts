import { afterEach, describe, expect, it } from "vitest";

import type { LadderEntry } from "../shared/engine-tiers.ts";
import { DEFAULT_HARNESS_WEIGHTS, UNKNOWN_HARNESS_WEIGHT, harnessWeight, parseHarnessWeights } from "../shared/harness-weights.ts";
import { checkedLadder, ladderForClass, resolveLadder } from "./engine-tiers.ts";
import { expandAnySubscription, modelRuns, orderRungs, setPublishedHarnessWeights, type ClassedModel } from "./ladder-order.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";

const rung = (engine: string, model: string): LadderEntry => ({ engine, model, modelClass: "Plata" });
const names = (ladder: readonly LadderEntry[]) => ladder.map((entry) => `${entry.engine}:${entry.model}`);

afterEach(() => setPublishedHarnessWeights(undefined));

describe("harness weights", () => {
  it("weighs a maker's own harness above a multi-model harness above a plain API plan", () => {
    expect(harnessWeight("grokAgent")).toBe(1);
    expect(harnessWeight("hermesAgent")).toBeGreaterThan(harnessWeight("cursorAgent"));
    expect(harnessWeight("cursorAgent")).toBeGreaterThan(harnessWeight("ollamaCloud"));
    expect(harnessWeight("fictionalAgent")).toBe(UNKNOWN_HARNESS_WEIGHT);
    expect(harnessWeight("claudeAgent")).toBe(harnessWeight("codex"));
  });

  it("reads a published block, dropping anything that is not a weight from 0 to 1", () => {
    expect(parseHarnessWeights({ grokAgent: 0.4, codex: 2, cursorAgent: "high", "bad name": 0.5 })).toEqual({ grokAgent: 0.4 });
    expect(parseHarnessWeights({ codex: 2 })).toBeUndefined();
    expect(parseHarnessWeights(["grokAgent"])).toBeUndefined();
    expect(harnessWeight("grokAgent", { grokAgent: 0.4 })).toBe(0.4);
    expect(harnessWeight("codex", { grokAgent: 0.4 })).toBe(DEFAULT_HARNESS_WEIGHTS.codex);
  });
});

describe("orderRungs", () => {
  it("orders by harness weight, then rank, one rung per provider per round", () => {
    const rungs = [rung("ollamaCloud", "plan-a"), rung("claudeAgent", "claude-a"), rung("claudeAgent", "claude-b"), rung("grokAgent", "grok-a")];
    expect(names(orderRungs(rungs))).toEqual(["claudeAgent:claude-a", "grokAgent:grok-a", "ollamaCloud:plan-a", "claudeAgent:claude-b"]);
  });

  it("follows the published weights", () => {
    const rungs = [rung("claudeAgent", "claude-a"), rung("ollamaCloud", "plan-a")];
    setPublishedHarnessWeights({ claudeAgent: 0.1 });
    expect(names(orderRungs(rungs))).toEqual(["ollamaCloud:plan-a", "claudeAgent:claude-a"]);
  });
});

describe("Any subscription", () => {
  const catalog: ClassedModel[] = [
    { modelClass: "Plata", runs: [{ driverKind: "claudeAgent", model: "claude-opus-5-5" }, { driverKind: "opencodeGo", model: "opencode/claude-opus-5-5" },
      { driverKind: "cursorAgent", model: "claude-opus-5-5-high" }, { driverKind: "hermesAgent", model: "nous:anthropic/claude-opus-5.5" }] },
    { modelClass: "Plata", runs: [{ driverKind: "grokAgent", model: "grok-4.7" }] },
  ];
  const any: LadderEntry = { engine: "claudeAgent", model: "claude-opus-5-5", anySubscription: true };

  it("becomes one rung per engine that runs the model, its own first, the others by harness weight", () => {
    expect(modelRuns(any, catalog)).toEqual([
      { engine: "claudeAgent", model: "claude-opus-5-5", modelClass: "Plata", anyAccount: true },
      { engine: "hermesAgent", model: "nous:anthropic/claude-opus-5.5", modelClass: "Plata", anyAccount: true },
      { engine: "opencodeGo", model: "opencode/claude-opus-5-5", modelClass: "Plata", anyAccount: true },
      { engine: "cursorAgent", model: "claude-opus-5-5-high", modelClass: "Plata", anyAccount: true },
    ]);
  });

  it("expands in place and leaves a route the ladder already names where the person put it", () => {
    const ladder = [rung("grokAgent", "grok-4.7"), any, rung("cursorAgent", "claude-opus-5-5-high")];
    expect(names(expandAnySubscription(ladder, catalog))).toEqual([
      "grokAgent:grok-4.7", "claudeAgent:claude-opus-5-5", "hermesAgent:nous:anthropic/claude-opus-5.5", "opencodeGo:opencode/claude-opus-5-5",
      "cursorAgent:claude-opus-5-5-high",
    ]);
  });

  it("leaves other rungs, and a model the catalog does not know, as they are", () => {
    const unknown: LadderEntry = { engine: "claudeAgent", model: "claude-fictional", anySubscription: true };
    expect(expandAnySubscription([rung("grokAgent", "grok-4.7"), unknown], catalog)).toEqual([rung("grokAgent", "grok-4.7"), unknown]);
    expect(modelRuns({ engine: "claudeAgent", anySubscription: true }, catalog)).toBeUndefined();
  });

  it("is saved only with a model, and a tier's ladder is expanded when a turn walks it", () => {
    expect(checkedLadder([any])).toEqual({ ok: true, ladder: [any] });
    expect(checkedLadder([{ engine: "claudeAgent", anySubscription: true }])).toEqual({ ok: true, ladder: [{ engine: "claudeAgent" }] });
    expect(names(ladderForClass("Plata", "Plata", [any], catalog))).toHaveLength(4);
  });

  it("moves a turn to another provider's subscription that serves the model when the first is signed out", () => {
    const candidate = (instanceId: string, driverKind: string, model: string, authenticated = true) => ({
      instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated },
      models: { default: model, options: [{ id: model, label: model }] }, capabilities: { agentsMcp: true },
    }) as unknown as EngineCandidate;
    const candidates = [candidate("claude-one", "claudeAgent", "claude-opus-5-5", false), candidate("cursor-one", "cursorAgent", "claude-opus-5-5-high")];
    const walked = resolveLadder(ladderForClass("Plata", "Plata", [any], catalog), { instanceId: "", model: "" }, { candidates, needsDelegation: false });
    expect(walked.choice?.selection).toEqual({ instanceId: "cursor-one", model: "claude-opus-5-5-high" });
    // Without the choice, the rung stays on Claude and nothing else is tried.
    const plain = resolveLadder([{ engine: "claudeAgent", model: "claude-opus-5-5" }], { instanceId: "", model: "" }, { candidates, needsDelegation: false });
    expect(plain.choice).toBeUndefined();
  });
});
