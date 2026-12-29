// The turn's pick when the ladder's own walk and the class-aware walk differ:
// every subscription, then free models in class order, then pay-per-use.
import { describe, expect, it } from "vitest";

import { needsWiderWalk, takeWider } from "./ladder-pick.ts";

const sub = { band: "subscription" as const };
const free = { band: "free" as const };
const key = { band: "key" as const };

describe("needsWiderWalk", () => {
  it("runs when the ladder found a free model, not only a key", () => {
    expect(needsWiderWalk(free, false)).toBe(true);
    expect(needsWiderWalk(key, false)).toBe(true);
    expect(needsWiderWalk(sub, true)).toBe(false);
  });
  it("with no pick, runs only when the thread's own engine is out", () => {
    expect(needsWiderWalk(undefined, true)).toBe(true);
    expect(needsWiderWalk(undefined, false)).toBe(false);
  });
});

describe("takeWider", () => {
  it("a subscription the ladder doesn't name beats a free model and a key", () => {
    expect(takeWider(free, sub)).toBe(true);
    expect(takeWider(key, sub)).toBe(true);
  });
  it("a free model picked in class order replaces one picked by account order", () => {
    expect(takeWider(free, free)).toBe(true);
  });
  it("a free model beats a key", () => {
    expect(takeWider(key, free)).toBe(true);
    expect(takeWider(key, key)).toBe(false);
  });
  it("never trades a free model for a key, or the ladder's subscription for anything", () => {
    expect(takeWider(free, key)).toBe(false);
    expect(takeWider(sub, sub)).toBe(false);
    expect(takeWider(free, undefined)).toBe(false);
  });
  it("takes whatever the wider walk found when the ladder found nothing", () => {
    expect(takeWider(undefined, key)).toBe(true);
    expect(takeWider(undefined, undefined)).toBe(true);
  });
});
