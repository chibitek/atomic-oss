import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/lib/i18n";
import { formatConversationTime } from "./relative-time";

// Local-time constructors keep these independent of the machine's timezone.
const now = new Date(2026, 8, 25, 14, 5).getTime(); // Fri Sep 25 2026, 14:05

afterEach(() => setLocale("en"));

describe("formatConversationTime", () => {
  it("shows a clock time for today", () => {
    expect(formatConversationTime(new Date(2026, 8, 25, 12, 31).getTime(), now, "en-GB")).toBe("12:31");
    expect(formatConversationTime(new Date(2026, 8, 25, 9, 5).getTime(), now, "en-US")).toMatch(/^9:05\sAM$/);
  });

  it("uses calendar days, not 24-hour windows, for Yesterday", () => {
    const justAfterMidnight = new Date(2026, 8, 25, 0, 10).getTime();
    expect(formatConversationTime(new Date(2026, 8, 24, 23, 50).getTime(), justAfterMidnight, "en-US")).toBe("Yesterday");
    expect(formatConversationTime(new Date(2026, 8, 24, 8, 0).getTime(), now, "en-US")).toBe("Yesterday");
  });

  it("names the weekday within the last week", () => {
    expect(formatConversationTime(new Date(2026, 8, 21, 9, 0).getTime(), now, "en-US")).toBe("Mon");
    expect(formatConversationTime(new Date(2026, 8, 19, 9, 0).getTime(), now, "en-US")).toBe("Sat");
  });

  it("falls back to a date, with the year only when it differs", () => {
    expect(formatConversationTime(new Date(2026, 8, 3, 9, 0).getTime(), now, "en-US")).toBe("Sep 3");
    expect(formatConversationTime(new Date(2026, 8, 18, 9, 0).getTime(), now, "en-US")).toBe("Sep 18");
    expect(formatConversationTime(new Date(2025, 11, 30, 9, 0).getTime(), now, "en-US")).toBe("Dec 30, 2025");
  });

  it("treats a future stamp from clock skew as today and rejects bad input", () => {
    expect(formatConversationTime(new Date(2026, 8, 25, 14, 6).getTime(), now, "en-GB")).toBe("14:06");
    expect(formatConversationTime(Number.NaN, now)).toBe("");
    expect(formatConversationTime(0, now)).toBe("");
  });

  it("translates Yesterday with the active language", () => {
    setLocale("de");
    expect(formatConversationTime(new Date(2026, 8, 24, 8, 0).getTime(), now)).not.toBe("Yesterday");
  });
});
