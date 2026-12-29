// Atomic Live's input guard and Esc kill switch (electron/atomic-live-guard.mjs).
import { describe, expect, it } from "vitest";
import { BOT_GRACE_MS, KILL_WINDOW_MS, createInputGuard, createKillSwitch } from "./atomic-live-guard.mjs";

function clock(start = 10_000) {
  let now = start;
  return { now: () => now, tick: (ms) => { now += ms; } };
}

describe("createInputGuard", () => {
  it("needs a baseline before it reports anything", () => {
    const guard = createInputGuard({ now: clock().now });
    expect(guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 5 })).toBe(false);
  });

  it("yields when the person moves the mouse", () => {
    const c = clock();
    const guard = createInputGuard({ now: c.now });
    guard.sample({ cursor: { x: 100, y: 100 }, idleSeconds: 3 });
    c.tick(200);
    expect(guard.sample({ cursor: { x: 102, y: 101 }, idleSeconds: 3 })).toBe(false);
    c.tick(200);
    expect(guard.sample({ cursor: { x: 160, y: 140 }, idleSeconds: 3 })).toBe(true);
  });

  it("yields when the person types (idle time resets)", () => {
    const c = clock();
    const guard = createInputGuard({ now: c.now });
    guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 8 });
    c.tick(200);
    expect(guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 9 })).toBe(false);
    c.tick(200);
    expect(guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 0 })).toBe(true);
  });

  it("ignores the bot's own input inside the grace window", () => {
    const c = clock();
    const guard = createInputGuard({ now: c.now });
    guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 8 });
    guard.noteBotAction();
    c.tick(BOT_GRACE_MS - 100);
    expect(guard.sample({ cursor: { x: 500, y: 500 }, idleSeconds: 0 })).toBe(false);
    c.tick(200);
    expect(guard.sample({ cursor: { x: 500, y: 500 }, idleSeconds: 1 })).toBe(false);
    c.tick(200);
    expect(guard.sample({ cursor: { x: 700, y: 500 }, idleSeconds: 1 })).toBe(true);
  });

  it("reset() drops the baseline", () => {
    const c = clock();
    const guard = createInputGuard({ now: c.now });
    guard.sample({ cursor: { x: 0, y: 0 }, idleSeconds: 8 });
    guard.reset();
    c.tick(1000);
    expect(guard.sample({ cursor: { x: 900, y: 900 }, idleSeconds: 0 })).toBe(false);
  });

  it("survives a sample with no data", () => {
    const guard = createInputGuard({ now: clock().now });
    expect(guard.sample({ cursor: null, idleSeconds: null })).toBe(false);
  });
});

describe("createKillSwitch (double Esc)", () => {
  it("pauses on one Esc and stops on a quick second Esc", () => {
    const c = clock();
    const kill = createKillSwitch({ now: c.now });
    expect(kill.press()).toBe("pause");
    expect(kill.armed()).toBe(true);
    c.tick(KILL_WINDOW_MS - 50);
    expect(kill.press()).toBe("stop");
    expect(kill.armed()).toBe(false);
  });

  it("a slow second Esc only pauses again", () => {
    const c = clock();
    const kill = createKillSwitch({ now: c.now });
    kill.press();
    c.tick(KILL_WINDOW_MS + 1);
    expect(kill.armed()).toBe(false);
    expect(kill.press()).toBe("pause");
  });

  it("a third quick Esc starts over", () => {
    const c = clock();
    const kill = createKillSwitch({ now: c.now });
    kill.press();
    c.tick(100);
    expect(kill.press()).toBe("stop");
    c.tick(100);
    expect(kill.press()).toBe("pause");
  });
});
