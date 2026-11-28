// The Start control sends a /godmode command the server's goal runner parses
// into a timed run.
import { describe, expect, it } from "vitest";

import { parseGoalCommand } from "../../shared/personal-goal";
import { godModeRunCommand } from "./GodModeRunBar";

describe("GOD MODE run starter", () => {
  it("sends a command the server reads as a timed run", () => {
    const text = godModeRunCommand("  Ship the release notes ", 2);
    expect(text).toBe("/godmode --hours 2 Ship the release notes");
    expect(parseGoalCommand(text)).toMatchObject({ action: "start", objective: "Ship the release notes", godModeMs: 2 * 60 * 60_000 });
  });

  it("offers up to the eight-hour maximum", () => {
    expect(parseGoalCommand(godModeRunCommand("x", 8))).toMatchObject({ godModeMs: 8 * 60 * 60_000 });
  });
});
