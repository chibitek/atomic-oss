// Regressions from the 2026-11-22 engine review (Erick: "if it fails for any
// reason, just go to the next one", and paid keys that were never used).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PayPerUseEpisode } from "../shared/engine-tiers.ts";
import { finalizeConnectionCapPick } from "./connection-cap-failover.ts";
import { PROVIDER_ERROR_REST_CAP_MS, providerErrorRestMs } from "./engine-rest.ts";
import { engineTiersIncludeFree, resolveLadder, withLadder, withTierClass } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { failureRestScope, limitedModelScope } from "./injected-model-rest.ts";
import { PayPerUseEpisodes } from "./pay-per-use.ts";

const MINUTE = 60_000;

describe("\"Keep going\" on paid keys", () => {
  let dir: string;
  let now: number;
  let announced: PayPerUseEpisode[];
  const episodes = () => new PayPerUseEpisodes(dir, (episode) => announced.push(episode), () => now);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-engine-reliability-"));
    now = Date.parse("2026-11-22T16:06:00Z");
    announced = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("survives a turn that is only placed on a subscription", () => {
    // 2026-11-22: two approvals lasted 4 s and 8.5 s, each ended by another
    // thread's turn being placed on a subscription that failed again.
    const store = episodes();
    store.keyBandUsed(now + 6 * MINUTE, "Hermes");
    store.keepGoing();
    now += 8_500;
    store.subscriptionUsed();
    expect(store.current()?.keptGoingAt).toBeDefined();
    expect(store.current()?.endedAt).toBeUndefined();
  });

  it("ends once a subscription actually answers a turn", () => {
    const store = episodes();
    store.keyBandUsed(now + 6 * MINUTE, "Hermes");
    store.keepGoing();
    now += MINUTE;
    store.subscriptionAnswered();
    expect(store.current()).toBeUndefined();
    expect(announced.at(-1)?.endedAt).toBe(now);
  });

  it("still ends an episode nobody approved when a subscription is placed", () => {
    const store = episodes();
    store.keyBandUsed(now + 6 * MINUTE, "Hermes");
    now += MINUTE;
    store.subscriptionUsed();
    expect(store.current()).toBeUndefined();
  });
});

describe("engineTiers settings", () => {
  const stored = { ladders: {}, includeFree: true, connectionRunOut: "keep-going" };

  it("keeps the run-out policy and free models when a ladder is saved", () => {
    const saved = withLadder(stored, "research", [{ engine: "kimiAgent" }]);
    expect(saved).toEqual({ ladders: { research: [{ engine: "atomic-engine", model: "atomic/auto" }, { engine: "kimiAgent" }] }, includeFree: true, connectionRunOut: "keep-going" });
    expect(engineTiersIncludeFree(withLadder(saved, "research", null))).toBe(true);
  });

  it("keeps them when a tier's class is saved or reset", () => {
    const changed = withTierClass(stored, "routine", "Mezcal");
    expect(changed).toEqual({ ladders: {}, classes: { routine: "Mezcal" }, includeFree: true, connectionRunOut: "keep-going" });
    expect(withTierClass(changed, "routine", null)).toEqual(stored);
  });
});

describe("a limit on one model", () => {
  const fable = "You've hit your Fable limit · resets 6am (America/New_York). Switch to another model, or manage usage credits.";
  const claude = { instanceId: "claude", driverKind: "claudeAgent" };

  it("rests that model alone, so the account's other models keep running", () => {
    expect(limitedModelScope(fable, "claude-fable-5")).toBe("model:claude-fable-5");
    expect(failureRestScope(claude, "claude-fable-5", { kind: "usage_limited", message: fable })).toBe("model:claude-fable-5");
  });

  it("rests the whole account for a limit that names no model", () => {
    expect(limitedModelScope("You've hit your 5-hour limit · resets 3:50am", "claude-opus-5-5")).toBeUndefined();
    expect(limitedModelScope("You've hit your usage limit. Try again in 2 days.", "gpt-6-astra")).toBeUndefined();
    expect(limitedModelScope(fable, "claude-opus-5-5")).toBeUndefined();
  });

  it("rests the whole engine for a stall, a dead key, or a failure before the prompt was accepted", () => {
    expect(failureRestScope(claude, "claude-fable-5", { kind: "stalled", message: fable })).toBeUndefined();
    expect(failureRestScope(claude, "claude-fable-5", { kind: "usage_limited", message: fable, permanent: true })).toBeUndefined();
    expect(failureRestScope(claude, "claude-fable-5", { kind: "provider_error", message: "Internal error: invalid_params (session/new)", setup: true })).toBeUndefined();
  });
});

describe("an engine that keeps failing the same way", () => {
  it("is benched for hours, not tried again every 15 minutes", () => {
    expect(providerErrorRestMs(1)).toBe(MINUTE);
    expect(providerErrorRestMs(5)).toBe(16 * MINUTE);
    expect(providerErrorRestMs(12)).toBe(PROVIDER_ERROR_REST_CAP_MS);
    expect(PROVIDER_ERROR_REST_CAP_MS).toBe(120 * MINUTE);
  });
});

describe("a pay-per-use key that shares a driver with a rung", () => {
  const engine = (instanceId: string, driverKind: string, models: string[], extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
    instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated: true },
    models: { default: models[0]!, options: models.map((id) => ({ id, label: id })) }, capabilities: { agentsMcp: true }, ...extra,
  });

  it("runs its own default model when the rung names one it does not offer", () => {
    // The Orchestrator's stored rung `openai-compat` / claude-opus-5.5 hid the Perplexity key as "no-model".
    const perplexity = engine("openai-compat-perplexity", "openai-compat", ["sonar-pro"]);
    const resolution = resolveLadder([{ engine: "openai-compat", model: "anthropic/claude-opus-5.5" }], { instanceId: "claude", model: "claude-opus-5-5" },
      { candidates: [perplexity], needsDelegation: false });
    expect(resolution.choice).toMatchObject({ selection: { instanceId: "openai-compat-perplexity", model: "sonar-pro" }, band: "key" });
  });
});

describe("a turn with nowhere left to move", () => {
  const base = {
    subscriptionLine: undefined, pausedUntil: undefined, skipped: [] as Array<{ reason: string; instanceId: string }>,
    payPerUsePausedLine: (until: number) => `paused until ${until}`, restingNamed: () => [], failedInstanceId: "claude", alreadyTried: ["claude"],
    cannotDrive: undefined, triedCount: 1, policy: "ask-before-paid" as const, paidApproved: false, local: false, currentLabel: "Claude",
    formatTime: (at: number) => `T${at}`, bookChoice: () => undefined, failureKind: "provider_error", choice: undefined,
  };

  it("asks about paid keys before it shows an engine's raw error", () => {
    const pick = finalizeConnectionCapPick({ ...base, skipped: [{ reason: "paused", instanceId: "openai-compat-perplexity" }] });
    expect(pick).not.toHaveProperty("passthrough");
    expect(pick).toMatchObject({ category: "failover_exhausted" });
  });

  it("shows the engine's own words only when it was the turn's one engine", () => {
    expect(finalizeConnectionCapPick(base)).toEqual({ passthrough: true });
    expect(finalizeConnectionCapPick({ ...base, triedCount: 3 })).not.toHaveProperty("passthrough");
  });
});
