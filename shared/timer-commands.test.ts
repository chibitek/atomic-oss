import { describe, expect, it } from "vitest";

import { parseTimerCommand, spokenDuration, spokenTime } from "./timer-commands.ts";
import vectors from "./timer-commands.vectors.json" with { type: "json" };

const local = (text: string) => new Date(text).getTime();
const now = local(vectors.now);

describe("timer commands", () => {
  it.each(vectors.cases.map((row) => [row.say, row.means] as const))("%s", (say, means) => {
    const at = means && "at" in means && typeof means.at === "string" ? { at: local(means.at) } : {};
    expect(parseTimerCommand(say, now)).toEqual(means && { ...means, ...at });
  });

  it("answers quickly on long or awkward text", () => {
    const started = performance.now();
    for (const text of ["set a " + "very ".repeat(38) + "timer", "remind me to " + "at 3 ".repeat(37), "a".repeat(5_000)]) parseTimerCommand(text, now);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("says durations and times plainly", () => {
    expect(spokenDuration(11 * 60_000)).toBe("11 minutes");
    expect(spokenDuration(3_661_000)).toBe("1 hour 1 minute 1 second");
    expect(spokenTime(local("2026-12-27T19:00"), now)).toBe("7:00 PM");
    expect(spokenTime(local("2026-12-28T07:00"), now)).toBe("tomorrow at 7:00 AM");
    expect(spokenTime(local("2027-01-01T06:00"), now)).toBe("Friday at 6:00 AM");
  });
});
