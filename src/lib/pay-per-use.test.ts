import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import {
  PAY_PER_USE_SHOWN_KEY, claimNotice, closesNotice, formatStamp, formatWhen, pauseLabel, payPerUseBody, spendingOnKeys,
} from "./pay-per-use";

// Wed Sep 30 2026, 9:00 AM in New York; every case pins the zone.
const now = Date.UTC(2026, 8, 30, 13, 0);
const zone = { now, locale: "en-US", timeZone: "America/New_York" };
const hour = 3_600_000;
// ICU writes a narrow no-break space before AM/PM.
const plain = (text: string) => text.replace(/\s/g, " ");

afterEach(() => {
  setLocale("en");
  vi.unstubAllGlobals();
});

describe("formatWhen", () => {
  it("says a time today, tomorrow, a weekday within the week, then a short date", () => {
    expect(plain(formatWhen(now + 4 * hour, zone))).toBe("at 1:00 PM");
    expect(plain(formatWhen(now + 24 * hour, zone))).toBe("tomorrow at 9:00 AM");
    expect(plain(formatWhen(now + 2 * 24 * hour, zone))).toBe("Friday at 9:00 AM");
    expect(plain(formatWhen(now + 6 * 24 * hour, zone))).toBe("Tuesday at 9:00 AM");
    expect(plain(formatWhen(now + 7 * 24 * hour, zone))).toBe("Oct 7 at 9:00 AM");
  });

  it("counts calendar days in the zone, not 24-hour windows", () => {
    // 11:30 PM tonight is still today; 12:30 AM is tomorrow.
    expect(plain(formatWhen(now + 14.5 * hour, zone))).toBe("at 11:30 PM");
    expect(plain(formatWhen(now + 15.5 * hour, zone))).toBe("tomorrow at 12:30 AM");
    // The same instant is already tomorrow in Tokyo.
    expect(plain(formatWhen(now + 4 * hour, { ...zone, timeZone: "Asia/Tokyo" }))).toBe("tomorrow at 2:00 AM");
  });

  it("drops the leading \"at\" today when read after \"until\"", () => {
    expect(plain(formatWhen(now + 4 * hour, { ...zone, bare: true }))).toBe("1:00 PM");
    expect(plain(formatWhen(now + 24 * hour, { ...zone, bare: true }))).toBe("tomorrow at 9:00 AM");
  });

  it("uses the locale's own clock", () => {
    expect(formatWhen(now + 4 * hour, { ...zone, locale: "en-GB" })).toBe("at 13:00");
  });
});

describe("formatStamp", () => {
  it("is a clock time today and a short date and time otherwise", () => {
    expect(plain(formatStamp(now - hour, zone))).toBe("8:00 AM");
    expect(plain(formatStamp(now - 24 * hour, zone))).toBe("Sep 29, 9:00 AM");
  });
});

describe("the notice's words", () => {
  const episode = { id: "ppu-1", startedAt: now };

  it("says what happened and, when known, who is back when", () => {
    const lead = "All your subscriptions have hit their limits. Atomic is now using your pay-per-use API keys, which cost per request.";
    expect(payPerUseBody(episode, zone)).toBe(lead);
    expect(plain(payPerUseBody({ ...episode, resumesAt: now + 2 * 24 * hour, resumesLabel: "Claude" }, zone)))
      .toBe(`${lead} Claude is back Friday at 9:00 AM.`);
    expect(plain(payPerUseBody({ ...episode, resumesAt: now + 4 * hour }, zone))).toBe(`${lead} A subscription is back at 1:00 PM.`);
  });

  it("pauses until the return, or for now when none is known", () => {
    expect(pauseLabel(episode, zone)).toBe("Pause for now");
    expect(plain(pauseLabel({ ...episode, resumesAt: now + 4 * hour }, zone))).toBe("Pause until 1:00 PM");
    expect(plain(pauseLabel({ ...episode, resumesAt: now + 24 * hour }, zone))).toBe("Pause until tomorrow at 9:00 AM");
  });

  it("contains no em dash", () => {
    const words = [payPerUseBody({ ...episode, resumesAt: now + hour, resumesLabel: "Claude" }, zone), pauseLabel(episode, zone)];
    for (const text of words) expect(text).not.toContain("—");
  });
});

describe("episode state", () => {
  const open = { id: "ppu-1", startedAt: now - hour };

  it("is spending on keys only while open, unpaused and not on local models", () => {
    expect(spendingOnKeys(open, now)).toBe(true);
    expect(spendingOnKeys({ ...open, endedAt: now }, now)).toBe(false);
    expect(spendingOnKeys({ ...open, pausedUntil: now + hour }, now)).toBe(false);
    expect(spendingOnKeys({ ...open, localUntil: now + hour }, now)).toBe(false);
    // A pause that is over (resumed) no longer holds turns back.
    expect(spendingOnKeys({ ...open, pausedUntil: now - 1 }, now)).toBe(true);
  });

  it("closes the notice on an end, a pause or local models", () => {
    expect(closesNotice(open)).toBe(false);
    expect(closesNotice({ ...open, endedAt: now })).toBe(true);
    expect(closesNotice({ ...open, pausedUntil: now })).toBe(true);
    expect(closesNotice({ ...open, localUntil: now })).toBe(true);
  });
});

describe("claimNotice", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });

  it("claims each episode once on this computer", () => {
    expect(claimNotice("ppu-1")).toBe(true);
    expect(claimNotice("ppu-1")).toBe(false);
    expect(claimNotice("ppu-2")).toBe(true);
    expect(JSON.parse(store.get(PAY_PER_USE_SHOWN_KEY)!)).toEqual(["ppu-2", "ppu-1"]);
  });

  it("remembers the last 50 episodes", () => {
    for (let index = 0; index < 60; index += 1) claimNotice(`ppu-${index}`);
    const shown = JSON.parse(store.get(PAY_PER_USE_SHOWN_KEY)!) as string[];
    expect(shown).toHaveLength(50);
    expect(shown[0]).toBe("ppu-59");
    expect(claimNotice("ppu-59")).toBe(false);
  });

  it("still shows the notice when storage is off or unreadable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    });
    expect(claimNotice("ppu-1")).toBe(true);
    store.set(PAY_PER_USE_SHOWN_KEY, "not json");
    vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: () => {} });
    expect(claimNotice("ppu-1")).toBe(true);
  });
});
