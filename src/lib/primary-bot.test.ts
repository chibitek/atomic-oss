import { describe, expect, it } from "vitest";

import { costLabel, intervalLabel, introDue, minutesToTime, sweepSummary, timeToMinutes } from "./primary-bot";

describe("primary bot settings helpers", () => {
  it("round-trips quiet hours through the time input", () => {
    expect(minutesToTime(22 * 60)).toBe("22:00");
    expect(minutesToTime(7 * 60 + 5)).toBe("07:05");
    expect(timeToMinutes("07:05")).toBe(425);
    expect(timeToMinutes("24:00")).toBeNull();
    expect(timeToMinutes("7:5")).toBeNull();
  });

  it("names intervals and costs plainly", () => {
    expect(intervalLabel(15)).toBe("15 minutes");
    expect(intervalLabel(60)).toBe("1 hour");
    expect(intervalLabel(120)).toBe("2 hours");
    expect(intervalLabel(0)).toBe("Off");
    expect(costLabel(0)).toBe("Free");
    expect(costLabel(0.004)).toBe("Under $0.01");
    expect(costLabel(0.12)).toBe("$0.12");
    expect(costLabel(null)).toBe("Cost not reported");
  });

  it("sums up a sweep in one line", () => {
    const base = { id: "s", at: 0, reason: "schedule" as const, durationMs: 1, costUsd: 0 };
    expect(sweepSummary({ ...base, findings: 0, turn: false, handled: 0, checkIn: false })).toBe("All clear");
    expect(sweepSummary({ ...base, findings: 2, turn: true, handled: 1, checkIn: true })).toBe("Found 2 · Chibi stepped in, handled 1 · checked in with you");
    expect(sweepSummary({ ...base, findings: 1, turn: false, turnSkipped: "no free engine", handled: 0, checkIn: false, quiet: true }))
      .toBe("Found 1 · Chibi did not step in (no free engine) · check-in held for quiet hours");
  });
});

describe("introDue", () => {
  const due = { seenLocally: false, serverSeenAt: undefined, canManage: true, welcomeDone: true };
  it("shows once, to someone who can act on it, after the welcome flow", () => {
    expect(introDue(due)).toBe(true);
    expect(introDue({ ...due, seenLocally: true })).toBe(false);
    expect(introDue({ ...due, serverSeenAt: 1 })).toBe(false);
    expect(introDue({ ...due, canManage: false })).toBe(false);
    expect(introDue({ ...due, welcomeDone: false })).toBe(false);
  });
});
