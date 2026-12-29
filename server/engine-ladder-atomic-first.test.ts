// Atomic Engine (Auto) is the default engine of every bot that is not pinned
// (Erick, 2026-12-23): it is the first rung of every tier's ladder, saved or
// generated. Before this, a saved ladder replaced the default wholesale, so a
// workspace whose ladders were edited before 2026-11-15 never started a turn
// on Atomic Engine: its bots walked Codex, Kimi, Gemini and Cursor first.
import { describe, expect, it } from "vitest";

import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { DEFAULT_LADDERS, MAX_LADDER_LENGTH, engineTierLadders, resolveLadder, withLadder } from "./engine-tiers.ts";
import { engineTiersView } from "./engine-tiers-view.ts";
import { ATOMIC_AUTO_RUNG, BOT_TIERS, atomicAutoFirst, type LadderEntry } from "../shared/engine-tiers.ts";

// The ladders saved on the owner's Mac, as config.json held them on
// 2026-12-23 (instance ids reduced to their driver kinds).
const SAVED: Record<"engineering" | "research" | "writing" | "routine", LadderEntry[]> = {
  engineering: [
    { engine: "codex", model: "gpt-6-astra" }, { engine: "claudeAgent", model: "claude-opus-5-5" }, { engine: "claude", model: "claude-opus-5-5" },
    { engine: "hermesAgent", model: "nous:anthropic/claude-opus-5.5" }, { engine: "ollamaCloud", model: "glm-5.3" },
  ],
  research: [
    { engine: "kimiAgent", model: "kimi-code/k3" }, { engine: "vibeAgent", model: "mistral-medium-3.5" },
    { engine: "antigravityAgent", model: "gemini-3.8-flash-low" }, { engine: "atomic-engine", model: "ollama::gemma4:e4b" },
  ],
  writing: [
    { engine: "claudeAgent", model: "claude-sonnet-5-5" }, { engine: "claude", model: "claude-sonnet-5-5" }, { engine: "claudeAgent", model: "claude-opus-5" },
    { engine: "codex", model: "gpt-5.6-luna" }, { engine: "opencodeGo", model: "opencode-go/gemini-4-argon" },
  ],
  routine: [
    { engine: "antigravityAgent", model: "gemini-3.8-flash-low" }, { engine: "museCode", model: "muse-spark-1.2" },
    { engine: "openai-compat", model: "MiniMax-M2.5" }, { engine: "cursorAgent", model: "auto" }, { engine: "mistral", model: "mistral-medium" },
  ],
};

const engine = (instanceId: string, driverKind: string, models: string[]): EngineCandidate => ({
  instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated: true },
  models: { default: models[0]!, options: models.map((id) => ({ id, label: id })) }, capabilities: { agentsMcp: true },
});
const ATOMIC = engine("atomic-engine", "customAcp", ["atomic/auto", "ollama::gemma4:e4b"]);
const CANDIDATES = [engine("codex", "codex", ["gpt-6-astra", "gpt-5.6-luna"]), engine("kimi", "kimiAgent", ["kimi-code/k3"]),
  engine("claude", "claudeAgent", ["claude-opus-5-5", "claude-sonnet-5-5"]), engine("gemini", "antigravityAgent", ["gemini-3.8-flash-low"]), ATOMIC];

describe("Atomic Engine (Auto) leads every ladder", () => {
  it("puts it first on each of the owner's saved ladders, keeping their rungs in order", () => {
    const ladders = engineTierLadders({ ladders: SAVED });
    for (const tier of ["engineering", "research", "writing", "routine"] as const) {
      expect(ladders[tier], tier).toEqual([{ ...ATOMIC_AUTO_RUNG }, ...SAVED[tier]]);
    }
    // An Atomic Engine rung on one named model is another rung: it stays put.
    expect(ladders.research.at(-1)).toEqual({ engine: "atomic-engine", model: "ollama::gemma4:e4b" });
    // A tier nobody edited is the default, which already starts with it.
    expect(ladders.orchestrator).toEqual(DEFAULT_LADDERS.orchestrator);
    for (const tier of BOT_TIERS) expect(ladders[tier][0], tier).toEqual({ ...ATOMIC_AUTO_RUNG });
  });

  it("moves the rung up when the ladder names it lower, and never repeats it", () => {
    const lower: LadderEntry[] = [{ engine: "codex" }, { engine: "atomic-engine", model: "atomic/auto", modelClass: "Plata" }, { engine: "claudeAgent" }];
    expect(atomicAutoFirst(lower)).toEqual([{ engine: "atomic-engine", model: "atomic/auto", modelClass: "Plata" }, { engine: "codex" }, { engine: "claudeAgent" }]);
    const first = [{ ...ATOMIC_AUTO_RUNG }, { engine: "codex" }];
    expect(atomicAutoFirst(first)).toEqual(first);
    expect(atomicAutoFirst(atomicAutoFirst(lower))).toEqual(atomicAutoFirst(lower));
    expect(atomicAutoFirst([])).toEqual([{ ...ATOMIC_AUTO_RUNG }]);
    // A full ladder still holds at most MAX_LADDER_LENGTH rungs.
    const full = Array.from({ length: MAX_LADDER_LENGTH }, (_, index) => ({ engine: `engine${index}` }));
    expect(engineTierLadders({ ladders: { routine: full } }).routine).toEqual([{ ...ATOMIC_AUTO_RUNG }, ...full.slice(0, MAX_LADDER_LENGTH - 1)]);
  });

  it("starts an unpinned bot's turn on Atomic Engine (Auto) from each saved ladder", () => {
    const ladders = engineTierLadders({ ladders: SAVED });
    for (const tier of ["engineering", "research", "writing", "routine"] as const) {
      const { choice } = resolveLadder(ladders[tier], { instanceId: "codex", model: "gpt-6-astra" }, { candidates: CANDIDATES, needsDelegation: false });
      expect(choice?.selection, tier).toEqual({ instanceId: "atomic-engine", model: "atomic/auto" });
    }
    // While Atomic Engine rests, the turn takes the person's next rung.
    const resting = resolveLadder(ladders.research, { instanceId: "codex", model: "gpt-6-astra" },
      { candidates: CANDIDATES, needsDelegation: false, resting: (candidate) => candidate.instanceId === "atomic-engine" });
    expect(resting.choice?.selection).toEqual({ instanceId: "kimi", model: "kimi-code/k3" });
  });

  it("shows Settings the order the server walks, and saves it without undoing it", () => {
    const view = engineTiersView({ ladders: SAVED }, CANDIDATES);
    const shown = (tier: string) => view.tiers.find((entry) => entry.tier === tier)!.ladder.map(({ engine, model }) => ({ engine, ...(model ? { model } : {}) }));
    expect(shown("research")).toEqual(engineTierLadders({ ladders: SAVED }).research);
    // Saving the editor's list back stores it once, in that order.
    const saved = withLadder({ ladders: SAVED }, "research", shown("research"));
    expect(saved.ladders.research).toEqual([{ ...ATOMIC_AUTO_RUNG }, ...SAVED.research]);
    expect(engineTierLadders(saved).research).toEqual(shown("research"));
    // A save with the rung dragged lower, or taken out, is stored with it first.
    expect(withLadder({}, "routine", SAVED.routine).ladders.routine).toEqual([{ ...ATOMIC_AUTO_RUNG }, ...SAVED.routine]);
    // The default with only that rung moved is the default: nothing is stored.
    const [auto, ...rest] = DEFAULT_LADDERS.writing;
    expect(withLadder({}, "writing", [...rest, auto!]).ladders).toEqual({});
  });
});
