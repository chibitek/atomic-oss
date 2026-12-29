// "If it fails for any reason, just go to the next one" (Erick, 2026-12-23):
// the ways a turn stopped, or skipped an account it could have used, while
// other engines were free.
import { describe, expect, it } from "vitest";

import { DEFAULT_TIER_CLASSES, type LadderEntry, type ModelClass } from "../shared/engine-tiers.ts";
import { finalizeConnectionCapPick } from "./connection-cap-failover.ts";
import { resolveFailover } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { triedAfter, wasTried } from "./tried-routes.ts";

const engine = (instanceId: string, driverKind: string, models: string[], extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
  instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated: true },
  models: { default: models[0]!, options: models.map((id) => ({ id, label: id })) }, capabilities: { agentsMcp: true }, ...extra,
});
const GRADES: Record<string, ModelClass> = {
  "claude-fable-5-2": "Mezcal", "claude-opus-5": "Plata", "gpt-6-astra": "Mezcal", "gpt-6-sol": "Plata",
  "nous:moonshotai/kimi-k3": "Plata", "kimi-coding:kimi-k3": "Plata", "deepinfra:zai/glm-5.3": "Plata",
};
const HERMES = engine("hermes", "hermesAgent", ["nous:moonshotai/kimi-k3", "kimi-coding:kimi-k3", "deepinfra:zai/glm-5.3"]);
const CLAUDE = engine("claude", "claudeAgent", ["claude-fable-5-2", "claude-opus-5"]);

const failover = (candidates: EngineCandidate[], failed: { instanceId: string; model: string }, tried: ReadonlySet<string>,
  extra: Partial<Parameters<typeof resolveFailover>[0]> = {}) =>
  resolveFailover({ ladder: [], failed, tried, modelClass: "Plata", mayDrop: true, context: { candidates, needsDelegation: false },
    classOf: (_candidate, model) => GRADES[model], ...extra }).choice?.selection;

describe("a short rate limit", () => {
  const base = {
    skipped: [], payPerUsePausedLine: () => "paused", restingNamed: () => [], failedInstanceId: "claude", alreadyTried: [], triedCount: 1,
    policy: "keep-going" as const, paidApproved: false, local: false, currentLabel: "Claude", formatTime: () => "soon", bookChoice: () => {},
    failureKind: "rate_limited",
  };
  const choice = { selection: { instanceId: "codex", model: "gpt-6-sol" }, modelClass: "Plata" as const, band: "subscription" as const };

  it("moves the turn to the next engine once the retries are spent", () => {
    expect(finalizeConnectionCapPick({ ...base, choice })).toEqual({ choice });
  });
  it("stops only when nothing else is free, and says so", () => {
    expect(finalizeConnectionCapPick(base)).toMatchObject({ line: expect.stringContaining("no other engine is free"), category: "failover_exhausted" });
  });
});

describe("what a failure rules out for the rest of the turn", () => {
  const refused = { kind: "provider_error", message: "HTTP 500" };

  it("is one provider on an engine that runs many", () => {
    const tried = triedAfter(["hermes"], HERMES, "nous:moonshotai/kimi-k3", refused);
    expect(wasTried(tried, HERMES, "nous:moonshotai/kimi-k3")).toBe(true);
    expect(wasTried(tried, HERMES, "kimi-coding:kimi-k3")).toBe(false);
    expect(failover([HERMES], { instanceId: "hermes", model: "nous:moonshotai/kimi-k3" }, new Set(tried))).toEqual({ instanceId: "hermes", model: "kimi-coding:kimi-k3" });
  });
  it("is one model when only that model is out", () => {
    const tried = triedAfter(["claude"], CLAUDE, "claude-fable-5-2", { kind: "usage_limited", message: "You've hit your Fable limit. Switch to another model." });
    expect(wasTried(tried, CLAUDE, "claude-fable-5-2")).toBe(true);
    expect(wasTried(tried, CLAUDE, "claude-opus-5")).toBe(false);
  });
  it("is the whole engine when it never started, stalled, or failed as one account", () => {
    for (const failure of [{ ...refused, setup: true }, { kind: "stalled", message: "" }]) {
      expect(wasTried(triedAfter(["hermes"], HERMES, "nous:moonshotai/kimi-k3", failure), HERMES, "kimi-coding:kimi-k3")).toBe(true);
    }
    expect(wasTried(triedAfter(["claude"], CLAUDE, "claude-opus-5", refused), CLAUDE, "claude-fable-5-2")).toBe(true);
  });
  it("counts every try, so a walk still ends", () => {
    const once = triedAfter(["hermes"], HERMES, "nous:moonshotai/kimi-k3", refused);
    const twice = triedAfter([...once, "hermes"], HERMES, "kimi-coding:kimi-k3", refused);
    expect(twice).toHaveLength(2);
    expect(failover([HERMES], { instanceId: "hermes", model: "kimi-coding:kimi-k3" }, new Set(twice))).toEqual({ instanceId: "hermes", model: "deepinfra:zai/glm-5.3" });
  });
});

describe("the accounts a person has", () => {
  it("runs a ChatGPT account on its own model when Codex's config defaults to another host", () => {
    const codex = engine("codex", "codex", ["ollama-launch::glm-5.3-flash:cloud", "gpt-6-sol"]);
    expect(failover([CLAUDE, codex], { instanceId: "claude", model: "claude-opus-5" }, new Set(["claude"]))).toEqual({ instanceId: "codex", model: "gpt-6-sol" });
  });

  it("uses a second account at the same company before a paid key at another", () => {
    const second = engine("claude-2", "claudeAgent", ["claude-opus-5"]);
    const key = engine("mistralKey", "openai-compat", ["mistral-large"], { billing: "payPerUse" } as Partial<EngineCandidate>);
    expect(failover([CLAUDE, second, key], { instanceId: "claude", model: "claude-opus-5" }, new Set(["claude"]))).toEqual({ instanceId: "claude-2", model: "claude-opus-5" });
  });
  it("uses a pay-per-use key set up inside Hermes once every subscription is out", () => {
    const resting = (_candidate: EngineCandidate, model: string) => !model.startsWith("deepinfra:");
    const context = { candidates: [CLAUDE, HERMES], needsDelegation: false, resting };
    expect(failover([], { instanceId: "claude", model: "claude-opus-5" }, new Set(["claude"]), { context })).toEqual({ instanceId: "hermes", model: "deepinfra:zai/glm-5.3" });
    expect(failover([], { instanceId: "claude", model: "claude-opus-5" }, new Set(["claude"]), { context: { ...context, keyBandPaused: true } })).toBeUndefined();
  });
  it("reaches a model of the class that a saved ladder does not name", () => {
    const saved: LadderEntry[] = [{ engine: "codex", model: "gpt-6-sol" }];
    const CODEX = engine("codex", "codex", ["gpt-6-sol"]);
    // Claude's default is Mezcal; its Plata model is only on the class ladder.
    const picked = failover([CODEX, CLAUDE], { instanceId: "codex", model: "gpt-6-sol" }, new Set(["codex"]), {
      ladder: saved, classLadder: (modelClass) => modelClass === "Plata" ? [{ engine: "claudeAgent", model: "claude-opus-5", modelClass }] : [],
    });
    expect(picked).toEqual({ instanceId: "claude", model: "claude-opus-5" });
  });
});

it("Engineering asks for Plata", () => {
  expect(DEFAULT_TIER_CLASSES.engineering).toBe("Plata");
});
