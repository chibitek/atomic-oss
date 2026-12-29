// A class chosen for one bot or thread (shared/engine-tiers.ts, EngineMode):
// the selection-mode rules, and the ladder and failover order its turns get.
import { describe, expect, it } from "vitest";

import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { classLadder, generateLadders, ladderForClass, resolveFailover, resolveLadder, type ClassedModel } from "./engine-tiers.ts";
import {
  DEFAULT_TIER_CLASSES, botEngineMode, engineModeFields, modeClass, parseClassChoice, threadEngineMode, type ModelClass,
} from "../shared/engine-tiers.ts";

const engine = (instanceId: string, driverKind: string, models: string[], extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
  instanceId,
  driverKind,
  displayName: instanceId,
  snapshot: { state: "available", authenticated: true },
  models: { default: models[0], options: models.map((id) => ({ id, label: id })) },
  capabilities: { agentsMcp: true },
  ...extra,
});

const CLAUDE = engine("claude", "claudeAgent", ["claude-opus-5-5", "claude-sonnet-5"]);
const CODEX = engine("codex", "codex", ["gpt-6-astra"]);
const GROK = engine("grok", "grokAgent", ["grok-4.7"]);
const KIMI = engine("kimi", "kimiAgent", ["kimi-code/k3"]);
const GATEWAY = engine("openaiCompat", "openai-compat", ["gpt-6-astra"]);

const MODELS: ClassedModel[] = [
  { modelClass: "Mezcal", runs: [{ driverKind: "claudeAgent", model: "claude-opus-5-5" }, { driverKind: "codex", model: "gpt-6-astra" }] },
  { modelClass: "Plata", runs: [{ driverKind: "grokAgent", model: "grok-4.7" }] },
  { modelClass: "Reposado", runs: [{ driverKind: "kimiAgent", model: "kimi-code/k3" }] },
  { modelClass: "Añejo", runs: [{ driverKind: "claudeAgent", model: "claude-sonnet-5" }] },
];
const GRADES: Record<string, ModelClass> = {
  "claude-opus-5-5": "Mezcal", "gpt-6-astra": "Mezcal", "grok-4.7": "Plata", "kimi-code/k3": "Reposado", "claude-sonnet-5": "Añejo",
};
const stored = { instanceId: "claude", model: "claude-opus-5-5" };

describe("engine mode", () => {
  it("is one mode at a time: a pin wins over a stale class, and an absent class is the tier's", () => {
    expect(botEngineMode({})).toEqual({ kind: "tier" });
    expect(botEngineMode({ modelClass: "Plata" })).toEqual({ kind: "class", modelClass: "Plata" });
    expect(botEngineMode({ enginePin: true })).toEqual({ kind: "pinned" });
    expect(botEngineMode({ enginePin: true, modelClass: "Plata" })).toEqual({ kind: "pinned" });
    expect(botEngineMode({ modelClass: "L2" })).toEqual({ kind: "tier" });
  });

  it("stores a class without a pin, a pin without a class, and Automatic with neither", () => {
    expect(engineModeFields({ kind: "class", modelClass: "Reposado" })).toEqual({ modelClass: "Reposado" });
    expect(engineModeFields({ kind: "pinned" })).toEqual({ enginePin: true });
    expect(engineModeFields({ kind: "tier" })).toEqual({});
  });

  it("lets a thread keep a person's model, take its own class or the tier, or follow its bot", () => {
    const bot = { modelClass: "Plata" as const };
    expect(threadEngineMode(bot, {})).toEqual({ kind: "pinned" });
    expect(threadEngineMode(bot, { modelAuto: true })).toEqual({ kind: "class", modelClass: "Plata" });
    expect(threadEngineMode(bot, { modelAuto: true, engineClass: "Añejo" })).toEqual({ kind: "class", modelClass: "Añejo" });
    expect(threadEngineMode(bot, { modelAuto: true, engineClass: "tier" })).toEqual({ kind: "tier" });
    // A thread's own class applies even while the bot is pinned.
    expect(threadEngineMode({ enginePin: true }, { modelAuto: true, engineClass: "Reposado" })).toEqual({ kind: "class", modelClass: "Reposado" });
    expect(threadEngineMode({ enginePin: true }, { modelAuto: true })).toEqual({ kind: "pinned" });
  });

  it("asks for the chosen class, else the tier's", () => {
    expect(modeClass({ kind: "class", modelClass: "Añejo" }, "Mezcal")).toBe("Añejo");
    expect(modeClass({ kind: "tier" }, "Plata")).toBe("Plata");
    expect(modeClass({ kind: "pinned" }, "Plata")).toBe("Plata");
  });

  it("accepts the four class names and null at the boundary, nothing else", () => {
    expect(parseClassChoice("Añejo")).toBe("Añejo");
    expect(parseClassChoice(null)).toBeNull();
    for (const value of ["anejo", "Anejo", "L1", "", 3, undefined, {}]) expect(parseClassChoice(value)).toBeUndefined();
  });
});

describe("a bot's ladder for its class", () => {
  // A tier that asks for Mezcal, so the classes below are not the tier's own.
  const tierLadders = generateLadders(MODELS, { ...DEFAULT_TIER_CLASSES, engineering: "Mezcal" });

  it("keeps the tier's own ladder for the tier's class, edits and Atomic Engine included", () => {
    expect(ladderForClass("Mezcal", "Mezcal", tierLadders.orchestrator, MODELS)).toEqual(tierLadders.orchestrator);
    const edited = [{ engine: "codex" }, { engine: "claudeAgent" }];
    expect(ladderForClass("Mezcal", "Mezcal", edited, MODELS)).toEqual(edited);
  });

  it("walks the chosen class's generated ladder instead of the tier's", () => {
    const ladder = ladderForClass("Plata", "Mezcal", tierLadders.engineering, MODELS);
    expect(ladder).toEqual(classLadder(MODELS, "Plata"));
    const choice = resolveLadder(ladder, stored, { candidates: [CLAUDE, CODEX, GROK, KIMI], needsDelegation: false }).choice;
    expect(choice).toMatchObject({ selection: { instanceId: "grok", model: "grok-4.7" }, band: "subscription" });
    // The tier's class still runs on its own ladder.
    expect(resolveLadder(tierLadders.engineering, stored, { candidates: [CLAUDE, CODEX, GROK, KIMI], needsDelegation: false }).choice?.selection)
      .toEqual(stored);
    // A lower class picks that class's model on the same engine.
    expect(resolveLadder(ladderForClass("Añejo", "Mezcal", tierLadders.engineering, MODELS), stored,
      { candidates: [CLAUDE, CODEX], needsDelegation: false }).choice?.selection).toEqual({ instanceId: "claude", model: "claude-sonnet-5" });
  });

  it("fails over as documented from the bot's class: its subscriptions, then other classes, then API keys last", () => {
    const failover = (resting: string[], candidates = [CLAUDE, CODEX, GROK, KIMI, GATEWAY]) => resolveFailover({
      ladder: ladderForClass("Plata", "Mezcal", tierLadders.engineering, MODELS),
      classLadder: (modelClass) => classLadder(MODELS, modelClass),
      failed: { instanceId: "grok", model: "grok-4.7" },
      context: { candidates, needsDelegation: false, resting: (candidate) => resting.includes(candidate.instanceId) },
      tried: new Set(["grok"]),
      modelClass: "Plata",
      mayDrop: true,
      classOf: (_candidate, model) => GRADES[model],
    }).choice;
    // Nothing else in Plata: the closest class below, Reposado, first.
    expect(failover([])).toMatchObject({ selection: { instanceId: "kimi" }, band: "subscription", modelClass: "Reposado", dropped: true });
    // Then Añejo, then the class above, still subscriptions.
    expect(failover(["kimi"])).toMatchObject({ selection: { instanceId: "claude", model: "claude-sonnet-5" }, modelClass: "Añejo" });
    expect(failover(["kimi", "claude"])).toMatchObject({ selection: { instanceId: "codex" }, band: "subscription", modelClass: "Mezcal" });
    // Every subscription resting: the API key, last.
    expect(failover(["kimi", "claude", "codex"])).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
  });
});
