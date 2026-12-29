// The composer's Goal control sends what buildGoalCommand writes, and the
// server reads it with parseGoalCommand: every draft the builder accepts has
// to come back as the same goal, criterion and limit.
import { describe, expect, it } from "vitest";

import {
  buildGoalCommand, GOAL_CRITERION_MAX, GOAL_DEFAULT_TURNS, GOAL_MAX_TURNS, GOAL_RUN_HOURS, GOAL_TEXT_MAX,
  goalStartDraftFromText, goalStartProblem, parseGoalCommand, type GoalStartDraft,
} from "./personal-goal.ts";

const roundTrip = (draft: GoalStartDraft) => parseGoalCommand(buildGoalCommand(draft));

describe("buildGoalCommand", () => {
  it("writes the two commands exactly", () => {
    expect(buildGoalCommand({ objective: "Ship the release notes" })).toBe("/goal --turns 20 Ship the release notes");
    expect(buildGoalCommand({ objective: "Ship the release notes", maxTurns: 5, criterion: "tests pass" }))
      .toBe('/goal --turns 5 --done "tests pass" Ship the release notes');
    expect(buildGoalCommand({ objective: "Ship the release notes", hours: 2 })).toBe("/godmode --hours 2 Ship the release notes");
    expect(buildGoalCommand({ objective: "Ship the release notes", hours: 8, criterion: "tests pass" }))
      .toBe('/godmode --hours 8 --done "tests pass" Ship the release notes');
  });

  it("round-trips a turn-limited goal", () => {
    expect(roundTrip({ objective: "  Fix the parser  ", maxTurns: 7, criterion: " every test passes " })).toEqual({
      action: "start", objective: "Fix the parser", maxTurns: 7, tokenBudget: undefined, criteria: ["every test passes"],
    });
    expect(roundTrip({ objective: "Fix the parser" })).toMatchObject({ action: "start", maxTurns: GOAL_DEFAULT_TURNS, criteria: [] });
  });

  it("round-trips every timed length on offer, and never sends a turn limit with one", () => {
    for (const hours of GOAL_RUN_HOURS) {
      const text = buildGoalCommand({ objective: "Fix the parser", hours, maxTurns: 7, criterion: "it is merged" });
      expect(text).not.toContain("--turns");
      expect(parseGoalCommand(text)).toEqual({
        action: "start", objective: "Fix the parser", maxTurns: GOAL_MAX_TURNS, criteria: ["it is merged"], godModeMs: hours * 3_600_000,
      });
    }
    expect(roundTrip({ objective: "x", hours: 0.5 })).toMatchObject({ godModeMs: 30 * 60_000 });
  });

  it("quotes a criterion with whichever quote it does not contain", () => {
    expect(buildGoalCommand({ objective: "x", criterion: "it's merged" })).toBe(`/goal --turns 20 --done "it's merged" x`);
    expect(buildGoalCommand({ objective: "x", criterion: 'CI says "green"' })).toBe(`/goal --turns 20 --done 'CI says "green"' x`);
    for (const criterion of ["it's merged", 'CI says "green"', "one-word", "--looks like a flag", "50% faster; no regressions (p95)", "合格 ✅"]) {
      expect(roundTrip({ objective: "Fix it", criterion }), criterion).toMatchObject({ objective: "Fix it", criteria: [criterion] });
      expect(roundTrip({ objective: "Fix it", hours: 1, criterion }), criterion).toMatchObject({ objective: "Fix it", criteria: [criterion] });
    }
  });

  it("keeps a criterion on one line and drops an empty one", () => {
    expect(roundTrip({ objective: "x", criterion: "first\n  second\r\nthird" })).toMatchObject({ criteria: ["first second third"] });
    expect(buildGoalCommand({ objective: "x", criterion: "   " })).toBe("/goal --turns 20 x");
  });

  it("keeps the goal text as written: quotes, line breaks, slashes and command words", () => {
    const goals = [
      `Rename "old" to 'new' everywhere`,
      "Line one\nLine two\n\n- a list item --done not a flag here",
      "stop the flaky test from failing",
      "replace the footer logo",
      "status page should load in under a second",
      "/Users/sample/project needs a README",
      "pause",
      "help",
      "Add --turns to the docs",
    ];
    for (const objective of goals) {
      expect(roundTrip({ objective }), objective).toMatchObject({ action: "start", objective, maxTurns: GOAL_DEFAULT_TURNS, criteria: [] });
      expect(roundTrip({ objective, hours: 4 }), objective).toMatchObject({ action: "start", objective, godModeMs: 4 * 3_600_000 });
    }
  });

  it("round-trips the longest goal and criterion and refuses anything longer", () => {
    const objective = "g".repeat(GOAL_TEXT_MAX);
    const criterion = "c".repeat(GOAL_CRITERION_MAX);
    expect(roundTrip({ objective, criterion })).toMatchObject({ objective, criteria: [criterion] });
    expect(roundTrip({ objective, criterion, hours: 8 })).toMatchObject({ objective, criteria: [criterion] });
    expect(goalStartProblem({ objective: `${objective}g` })).toBe("objective-too-long");
    expect(goalStartProblem({ objective: "x", criterion: `${criterion}c` })).toBe("criterion-too-long");
  });

  it("holds the turn limit to the shared bounds", () => {
    expect(roundTrip({ objective: "x", maxTurns: 1 })).toMatchObject({ maxTurns: 1 });
    expect(roundTrip({ objective: "x", maxTurns: GOAL_MAX_TURNS })).toMatchObject({ maxTurns: GOAL_MAX_TURNS });
    for (const maxTurns of [0, -3, 2.5, GOAL_MAX_TURNS + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(goalStartProblem({ objective: "x", maxTurns }), String(maxTurns)).toBe("turns");
      expect(() => buildGoalCommand({ objective: "x", maxTurns })).toThrow(/turns/);
    }
  });

  it("holds a timed run to five minutes through eight hours", () => {
    expect(goalStartProblem({ objective: "x", hours: 5 / 60 })).toBeNull();
    expect(goalStartProblem({ objective: "x", hours: 8 })).toBeNull();
    for (const hours of [0, -1, 4 / 60, 8.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(goalStartProblem({ objective: "x", hours }), String(hours)).toBe("hours");
    }
    // A turn limit is not read for a timed run, so a bad one does not block it.
    expect(goalStartProblem({ objective: "x", hours: 2, maxTurns: 0 })).toBeNull();
  });

  it("names what it cannot send instead of sending something the parser reads differently", () => {
    expect(goalStartProblem({ objective: "   " })).toBe("objective-empty");
    expect(goalStartProblem({ objective: "--done x the rest" })).toBe("objective-flag");
    expect(goalStartProblem({ objective: "x", criterion: `both ' and "` })).toBe("criterion-quotes");
    expect(() => buildGoalCommand({ objective: "" })).toThrow(/objective-empty/);
    expect(() => buildGoalCommand({ objective: "--turns 3 x", hours: 1 })).toThrow(/objective-flag/);
  });
});

describe("goalStartDraftFromText", () => {
  it("takes plain composer text as the goal", () => {
    expect(goalStartDraftFromText("  Ship the release notes \n")).toEqual({ objective: "Ship the release notes" });
    expect(goalStartDraftFromText("/Users/sample/project needs a README")).toEqual({ objective: "/Users/sample/project needs a README" });
    expect(goalStartDraftFromText("   ")).toBeNull();
  });

  it("reads a typed start back into its parts", () => {
    expect(goalStartDraftFromText('/goal --turns 5 --done "tests pass" Fix it')).toEqual({ objective: "Fix it", maxTurns: 5, criterion: "tests pass" });
    expect(goalStartDraftFromText("/godmode --hours 4 Fix it")).toEqual({ objective: "Fix it", hours: 4 });
    expect(goalStartDraftFromText("/goal replace Fix it")).toEqual({ objective: "Fix it", maxTurns: GOAL_DEFAULT_TURNS });
  });

  it("starts from nothing for a control command or a command it cannot read", () => {
    expect(goalStartDraftFromText("/goal pause")).toBeNull();
    expect(goalStartDraftFromText("/goal")).toBeNull();
    expect(goalStartDraftFromText("/goal --bogus 3 x")).toBeNull();
  });

  it("gives back a draft the builder sends unchanged", () => {
    for (const text of ['/goal --turns 5 --done "tests pass" Fix it', "/godmode --hours 4 --done 'it is \"green\"' Fix it"]) {
      const draft = goalStartDraftFromText(text)!;
      expect(parseGoalCommand(buildGoalCommand(draft))).toEqual(parseGoalCommand(text));
    }
  });
});
