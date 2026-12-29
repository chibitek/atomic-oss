import { describe, expect, it } from "vitest";

import type { GroupGoalRunCardData } from "../../shared/group-goal-run";
import type { Message } from "@/state/store";
import { goalElapsed, goalGlow, openGoalRun } from "./composer-goal";

function receipt(id: string, status: GroupGoalRunCardData["status"]): Message {
  return {
    id, role: "bot", kind: "goal.run", at: 1,
    goalRun: { runId: id, goal: "Ship the release", status, coordinatorBotId: "bot-1", coordinatorName: "Sprout", turnCount: 2, maxTurns: 10, startedAt: 0 },
  };
}

describe("openGoalRun", () => {
  it("pins the newest open goal", () => {
    expect(openGoalRun([receipt("a", "stopped"), receipt("b", "paused")])?.runId).toBe("b");
  });

  it("is closed once the newest goal has finished", () => {
    expect(openGoalRun([receipt("a", "working"), receipt("b", "completed")])).toBeUndefined();
    expect(openGoalRun([])).toBeUndefined();
  });
});

describe("goalGlow", () => {
  it("glows when a goal is set, and not otherwise", () => {
    expect(goalGlow(receipt("a", "working").goalRun, "chat")).toBe(true);
    expect(goalGlow(undefined, "goal")).toBe(true);
    expect(goalGlow(undefined, "chat")).toBe(false);
  });
});

describe("goalElapsed", () => {
  it("formats like the desktop goal timer", () => {
    expect(goalElapsed(((2 * 24 + 21) * 3600 + 60 + 27) * 1000)).toBe("2d 21h 1m 27s");
    expect(goalElapsed(65_000)).toBe("1m 5s");
    expect(goalElapsed(-5)).toBe("0s");
  });
});
