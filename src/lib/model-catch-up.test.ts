import { afterEach, describe, expect, it } from "vitest";

import {
  advanceModelCatchUp, clearModelCatchUp, markModelCatchUp, modelCatchUps, nextCatchUpPhase, switchNeedsCatchUp,
} from "./model-catch-up";

afterEach(() => { for (const id of modelCatchUps().keys()) clearModelCatchUp(id); });

describe("model catch-up", () => {
  it("asks only when a thread with history moves to another engine", () => {
    expect(switchNeedsCatchUp("claude", "codex", 4)).toBe(true);
    expect(switchNeedsCatchUp("claude", "claude", 4)).toBe(false);
    expect(switchNeedsCatchUp("claude", "codex", 0)).toBe(false);
  });

  it("waits, catches up while the next turn runs, then is up to speed", () => {
    expect(nextCatchUpPhase("ready", false)).toBe("ready");
    expect(nextCatchUpPhase("ready", true)).toBe("catching-up");
    expect(nextCatchUpPhase("catching-up", true)).toBe("catching-up");
    expect(nextCatchUpPhase("catching-up", false)).toBe("caught-up");
    expect(nextCatchUpPhase("caught-up", true)).toBe("caught-up");
  });

  it("follows the thread's turn and clears only the line it raised", () => {
    const first = markModelCatchUp("t1", "Codex", 1_000);
    advanceModelCatchUp("t1", true);
    expect(modelCatchUps().get("t1")?.phase).toBe("catching-up");
    const second = markModelCatchUp("t1", "Grok", 1_000);
    expect(second.at).toBe(first.at + 1);
    clearModelCatchUp("t1", first.at);
    expect(modelCatchUps().get("t1")).toMatchObject({ model: "Grok", phase: "ready" });
    clearModelCatchUp("t1", second.at);
    expect(modelCatchUps().has("t1")).toBe(false);
  });
});
