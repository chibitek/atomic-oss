import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/lib/i18n";
import {
  ENGINE_SWITCH_BANNER_KEY, ENGINE_SWITCH_VISIBLE_MS, announceEngineSwitch, clearEngineSwitch, currentEngineSwitch, engineSwitchBannerOn,
  engineSwitchIsFresh, engineSwitchText, setEngineSwitchBanner, subscribeEngineSwitch,
} from "./engine-switch";

// Wed Sep 30 2026, 9:00 AM in New York; every case pins the zone.
const now = Date.UTC(2026, 8, 30, 13, 0);
const zone = { now, locale: "en-US", timeZone: "America/New_York" };
const hour = 3_600_000;
const plain = (text: string) => text.replace(/\s/g, " ");
const notice = {
  reason: "usage_limited" as const,
  from: { instanceId: "claude", model: "opus", label: "Claude · Opus 5" },
  to: { instanceId: "codex", model: "gpt-6", label: "Codex · GPT-6" },
  restingUntil: now + 4 * hour,
};

afterEach(() => setLocale("en"));

describe("engineSwitchText", () => {
  it("names the new engine and when the old one resets", () => {
    expect(plain(engineSwitchText(notice, zone))).toBe("Claude is used up until 1:00 PM. Running on Codex · GPT-6.");
    expect(plain(engineSwitchText({ ...notice, toClass: "Plata" }, zone))).toBe("Claude is used up until 1:00 PM. Running on Codex · GPT-6 (Plata).");
    expect(plain(engineSwitchText({ ...notice, restingUntil: now + 24 * hour }, zone))).toBe("Claude is used up until tomorrow at 9:00 AM. Running on Codex · GPT-6.");
  });

  it("says when any other failure is back, and that a sign-in is needed", () => {
    expect(plain(engineSwitchText({ ...notice, reason: "provider_error", restingUntil: now + hour / 4 }, zone))).toBe("Switched from Claude to Codex · GPT-6. Claude is back at 9:15 AM.");
    expect(engineSwitchText({ ...notice, reason: "auth_failed" }, zone)).toBe("Switched from Claude to Codex · GPT-6. Claude needs sign-in.");
  });

  it("leaves out a reset that is already past", () => {
    expect(engineSwitchText({ ...notice, restingUntil: now - 1 }, zone)).toBe("Switched from Claude to Codex · GPT-6.");
  });

  it("contains no em dash", () => {
    expect(engineSwitchText(notice, zone)).not.toContain("—");
  });
});

describe("the banner setting", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
  };

  // Erick, 2026-12-16: falling back is silent. The banner is something a person opts into.
  it("is off by default and remembers on on this computer", () => {
    const storage = memory();
    expect(engineSwitchBannerOn(storage)).toBe(false);
    setEngineSwitchBanner(true, storage);
    expect(storage.values.get(ENGINE_SWITCH_BANNER_KEY)).toBe("on");
    expect(engineSwitchBannerOn(storage)).toBe(true);
    setEngineSwitchBanner(false, storage);
    expect(engineSwitchBannerOn(storage)).toBe(false);
  });

  it("stays off when storage cannot be read or holds anything but on", () => {
    expect(engineSwitchBannerOn({ getItem: () => { throw new Error("denied"); } })).toBe(false);
    expect(engineSwitchBannerOn({ getItem: () => null })).toBe(false);
    expect(engineSwitchBannerOn({ getItem: () => "yes" })).toBe(false);
  });
});

describe("engineSwitchIsFresh", () => {
  it("shows a switch that just happened, not one replayed after a reconnect", () => {
    expect(engineSwitchIsFresh(new Date(now - 5_000).toISOString(), now)).toBe(true);
    expect(engineSwitchIsFresh(new Date(now - 5 * 60_000).toISOString(), now)).toBe(false);
    expect(engineSwitchIsFresh(undefined, now)).toBe(true);
  });
});

describe("announceEngineSwitch is silent unless the person opted in", () => {
  const event = {
    type: "turn.engine_failover" as const, eventId: "e1", provider: "claudeAgent", threadId: "t1", createdAt: new Date(now).toISOString(),
    reason: "usage_limited" as const, attempt: 1, restingUntil: now + hour,
    from: { instanceId: "claude", model: "opus", label: "Claude" }, to: { instanceId: "codex", model: "gpt", label: "Codex" },
  } as Parameters<typeof announceEngineSwitch>[0];
  afterEach(() => clearEngineSwitch());

  it("raises no banner, schedules nothing and tells no subscriber when nothing is stored", () => {
    const scheduled: number[] = [];
    let heard = 0;
    const stop = subscribeEngineSwitch(() => { heard++; });
    expect(announceEngineSwitch(event, { now, on: engineSwitchBannerOn({ getItem: () => null }), schedule: (_run, ms) => scheduled.push(ms) })).toBeNull();
    // The default, as the store calls it, with no browser storage in this environment.
    expect(announceEngineSwitch(event, { now, schedule: (_run, ms) => scheduled.push(ms) })).toBeNull();
    stop();
    expect(currentEngineSwitch()).toBeNull();
    expect(scheduled).toEqual([]);
    expect(heard).toBe(0);
  });

  it("every reason and class stays silent by default", () => {
    for (const reason of ["usage_limited", "auth_failed", "stalled", "rate_limited", "request_rejected", "provider_error"] as const) {
      for (const toClass of [undefined, "Mezcal", "Plata", "Reposado", "Añejo"] as const) {
        expect(announceEngineSwitch({ ...event, reason, ...(toClass ? { toClass } : {}) }, { now, on: engineSwitchBannerOn({ getItem: () => null }) })).toBeNull();
      }
    }
  });
});

describe("announceEngineSwitch", () => {
  const failover = {
    type: "turn.engine_failover" as const, eventId: "e1", provider: "claudeAgent", threadId: "t1", createdAt: new Date(now).toISOString(),
    reason: "usage_limited" as const, attempt: 1, restingUntil: now + hour,
    from: { instanceId: "claude", model: "opus", label: "Claude" }, to: { instanceId: "codex", model: "gpt", label: "Codex" },
  } as Parameters<typeof announceEngineSwitch>[0];
  afterEach(() => clearEngineSwitch());

  it("raises the banner for its thread, then takes it down after it fades", () => {
    const timers: Array<{ run: () => void; ms: number }> = [];
    let changes = 0;
    const stop = subscribeEngineSwitch(() => { changes += 1; });
    const raised = announceEngineSwitch(failover, { now, on: true, schedule: (run, ms) => timers.push({ run, ms }) });
    expect(raised).toMatchObject({ threadId: "t1", reason: "usage_limited", restingUntil: now + hour, to: { label: "Codex" } });
    expect(currentEngineSwitch()).toBe(raised);
    expect(timers.map((timer) => timer.ms)).toEqual([ENGINE_SWITCH_VISIBLE_MS]);
    timers[0]!.run();
    expect(currentEngineSwitch()).toBeNull();
    expect(changes).toBe(2);
    stop();
  });

  it("keeps a newer switch up when the older one's timer fires", () => {
    const timers: Array<() => void> = [];
    const schedule = (run: () => void) => void timers.push(run);
    announceEngineSwitch(failover, { now, on: true, schedule });
    const newer = announceEngineSwitch({ ...failover, eventId: "e2" }, { now, on: true, schedule });
    timers[0]!();
    expect(currentEngineSwitch()).toBe(newer);
    timers[1]!();
    expect(currentEngineSwitch()).toBeNull();
  });

  it("stays quiet when the person turned it off, or for a replay after a reconnect", () => {
    const schedule = () => undefined;
    expect(announceEngineSwitch(failover, { now, on: false, schedule })).toBeNull();
    expect(announceEngineSwitch({ ...failover, createdAt: new Date(now - 10 * 60_000).toISOString() }, { now, on: true, schedule })).toBeNull();
    expect(currentEngineSwitch()).toBeNull();
  });
});
