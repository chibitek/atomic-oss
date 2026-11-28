import { describe, expect, it } from "vitest";

import { budgetLimits, DEFAULT_WATCH_BUDGET, SessionBudget } from "./budget.ts";

describe("budgetLimits", () => {
  it("defaults to decision 5: 60 live calls, 20 frames, one summary, warn at 80 percent", () => {
    expect(budgetLimits(undefined)).toEqual({ liveCalls: 60, frames: 20, summaries: 1, warnAt: 0.8, callsPerMinute: 3 });
  });

  it("takes Settings values, clamped, and ignores anything malformed", () => {
    expect(budgetLimits({ liveCalls: 3, frames: -5, summaries: 4, warnAt: 0.5, callsPerMinute: "9" }))
      .toEqual({ ...DEFAULT_WATCH_BUDGET, liveCalls: 3, frames: 0, summaries: 1, warnAt: 0.5 });
    expect(budgetLimits([1, 2])).toEqual(DEFAULT_WATCH_BUDGET);
  });
});

describe("SessionBudget", () => {
  it("A8: with 3 live calls, the fourth is refused at the cap and the summary still runs", () => {
    const budget = new SessionBudget({ ...DEFAULT_WATCH_BUDGET, liveCalls: 3 });
    const minute = 60_000;
    for (let call = 0; call < 3; call += 1) expect(budget.spend("live", call * minute)).toEqual({ ok: true });
    expect(budget.spend("live", 3 * minute)).toEqual({ ok: false, reason: "cap" });
    expect(budget.snapshot()).toMatchObject({ used: { liveCalls: 3 }, liveExhausted: true, warn: true });
    expect(budget.spend("summary", 3 * minute)).toEqual({ ok: true });
    expect(budget.spend("summary", 3 * minute)).toEqual({ ok: false, reason: "cap" });
  });

  it("A11: caps live calls per wall-clock minute, so 2x playback cannot double the rate", () => {
    const budget = new SessionBudget();
    const sent: number[] = [];
    // A window closes every 12.5 s of wall time at 2x (25 s windows).
    for (let wall = 12_500; wall <= 5 * 60_000; wall += 12_500) if (budget.spend("live", wall).ok) sent.push(wall);
    for (const at of sent) expect(sent.filter((other) => other > at - 60_000 && other <= at).length).toBeLessThanOrEqual(3);
    expect(budget.check("live", sent.at(-1)!)).toEqual({ ok: false, reason: "rate" });
  });

  it("warns at 80 percent of live calls or frames", () => {
    const budget = new SessionBudget({ ...DEFAULT_WATCH_BUDGET, frames: 5 });
    for (let frame = 0; frame < 3; frame += 1) budget.spend("frame", 0);
    expect(budget.snapshot().warn).toBe(false);
    budget.spend("frame", 0);
    expect(budget.snapshot()).toMatchObject({ warn: true, framesExhausted: false });
    budget.spend("frame", 0);
    expect(budget.snapshot().framesExhausted).toBe(true);
  });

  it("gives back a call that never went out", () => {
    const budget = new SessionBudget({ ...DEFAULT_WATCH_BUDGET, liveCalls: 1 });
    budget.spend("live", 0);
    budget.refund("live");
    expect(budget.spend("live", 1)).toEqual({ ok: true });
  });

  it("gives back the refunded call's own minute slot, not the newest one", () => {
    const budget = new SessionBudget({ ...DEFAULT_WATCH_BUDGET, callsPerMinute: 2 });
    budget.spend("live", 0);
    budget.spend("live", 1_000);
    budget.refund("live", 0);
    expect(budget.spend("live", 2_000)).toEqual({ ok: true });
    // The call booked at 1 s still counts until 61 s; the refunded one does not.
    expect(budget.check("live", 60_500)).toEqual({ ok: false, reason: "rate" });
  });
});
