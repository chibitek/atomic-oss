import { describe, expect, it } from "vitest";

import { formatElapsed, stepsLabel, workingLabel } from "../src/work-status";

describe("elapsed time", () => {
  it("reads like Claude Code's timer", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(12_900)).toBe("12s");
    expect(formatElapsed(65_000)).toBe("1m 05s");
    expect(formatElapsed(3_723_000)).toBe("1h 02m");
    expect(formatElapsed(-5_000)).toBe("0s");
    expect(formatElapsed(Number.NaN)).toBe("0s");
  });

  it("labels the working line from when the request was sent", () => {
    expect(workingLabel(1_000, 13_000)).toBe("Working… 12s");
    expect(workingLabel(undefined, 13_000)).toBe("Working…");
  });
});

describe("steps line", () => {
  it("counts steps while working, then adds how long the turn took", () => {
    expect(stepsLabel({ count: 3, failed: 0, live: true, durationMs: 9_000 })).toBe("Working · 3 steps");
    expect(stepsLabel({ count: 6, failed: 0, live: false, durationMs: 34_000 })).toBe("Worked for 34s · 6 steps");
    expect(stepsLabel({ count: 1, failed: 1, live: false })).toBe("Worked · 1 step · 1 failed");
    expect(stepsLabel({ count: 2, failed: 0, live: false, durationMs: 400 })).toBe("Worked · 2 steps");
  });
});
