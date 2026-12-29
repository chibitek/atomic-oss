import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PayPerUseEpisode } from "../shared/engine-tiers.ts";
import { DEFAULT_PAUSE_MS, PAY_PER_USE_FILE, PayPerUseEpisodes } from "./pay-per-use.ts";

const MINUTE = 60_000;

describe("PayPerUseEpisodes", () => {
  let dir: string;
  let now: number;
  let announced: PayPerUseEpisode[];
  const episodes = () => new PayPerUseEpisodes(dir, (episode) => announced.push(episode), () => now);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-pay-per-use-"));
    now = Date.parse("2026-09-30T20:00:00Z");
    announced = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("announces an episode once, however many turns run on keys, and ends it when a subscription is free", () => {
    const store = episodes();
    store.keyBandUsed(now + 90 * MINUTE);
    store.countTurn();
    now += MINUTE;
    store.keyBandUsed(now + 60 * MINUTE);
    store.countTurn();
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({ startedAt: now - MINUTE, resumesAt: now - MINUTE + 90 * MINUTE });
    // The expected end follows the soonest known return.
    expect(store.current()).toMatchObject({ resumesAt: now + 60 * MINUTE, turns: 2 });

    now += MINUTE;
    store.subscriptionUsed();
    expect(store.current()).toBeUndefined();
    expect(announced).toHaveLength(2);
    expect(announced[1]).toMatchObject({ endedAt: now });
    // A second exhaustion is a new episode, announced again.
    store.keyBandUsed(undefined);
    expect(announced).toHaveLength(3);
    expect(store.history().map((episode) => episode.endedAt === undefined)).toEqual([true, false]);
  });

  it("pauses until the soonest subscription is back, or for a default when none is known", () => {
    const store = episodes();
    expect(store.pause()).toBeUndefined();
    store.keyBandUsed(now + 45 * MINUTE);
    expect(store.pause()).toMatchObject({ pausedUntil: now + 45 * MINUTE });
    expect(store.pausedUntil()).toBe(now + 45 * MINUTE);
    now += 46 * MINUTE;
    expect(store.pausedUntil()).toBeUndefined();

    store.subscriptionUsed();
    store.keyBandUsed(undefined);
    store.pause();
    expect(store.pausedUntil()).toBe(now + DEFAULT_PAUSE_MS);
    store.resume();
    expect(store.pausedUntil()).toBeUndefined();
  });

  it("runs on local models until a subscription is back, instead of a pause, and names that subscription", () => {
    const store = episodes();
    expect(store.useLocal()).toBeUndefined();
    store.keyBandUsed(now + 20 * MINUTE, "Claude");
    expect(announced[0]).toMatchObject({ resumesAt: now + 20 * MINUTE, resumesLabel: "Claude" });
    store.pause();
    expect(store.useLocal()).toMatchObject({ localUntil: now + 20 * MINUTE });
    expect(store.pausedUntil()).toBeUndefined();
    expect(store.localUntil()).toBe(now + 20 * MINUTE);
    store.resume();
    expect(store.localUntil()).toBeUndefined();
    store.useLocal();
    now += MINUTE;
    store.subscriptionUsed();
    expect(store.localUntil()).toBeUndefined();
    expect(store.history()[0]).toMatchObject({ localUntil: now, endedAt: now });
  });

  it("asks the Private Bot again for the other payer's key, and once an unanswered pause is over", () => {
    const store = new PayPerUseEpisodes(dir, (episode) => announced.push(episode), () => now, { scope: "personal" });
    store.keyBandUsed(undefined);
    store.keepGoing();
    now += MINUTE;
    store.keyBandUsed(undefined, undefined, true);
    expect(store.current()).toMatchObject({ company: true });
    expect(store.current()?.keptGoingAt).toBeUndefined();
    store.pause();
    const paused = store.current()!.id;
    store.keyBandUsed(undefined, undefined, true);
    expect(store.current()!.id).toBe(paused);
    now += DEFAULT_PAUSE_MS + MINUTE;
    store.keyBandUsed(undefined, undefined, true);
    expect(store.current()!.id).not.toBe(paused);
    expect(store.pausedUntil()).toBeUndefined();
  });

  it("records \"Keep going\" on the open episode only, once, across a restart", () => {
    const store = episodes();
    expect(store.keepGoing()).toBeUndefined();
    store.keyBandUsed(now + 30 * MINUTE);
    const kept = now;
    expect(store.keepGoing()).toMatchObject({ keptGoingAt: kept });
    now += MINUTE;
    store.keepGoing();
    expect(episodes().current()).toMatchObject({ keptGoingAt: kept });
    store.subscriptionAnswered();
    expect(store.keepGoing()).toBeUndefined();
  });

  it("survives a restart, in a private file, and drops malformed episodes", () => {
    episodes().keyBandUsed(now + 30 * MINUTE);
    const file = join(dir, PAY_PER_USE_FILE);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(episodes().current()).toMatchObject({ resumesAt: now + 30 * MINUTE });
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
    writeFileSync(file, JSON.stringify({ version: 1, episodes: [{ id: "a", startedAt: now }, { id: 3 }, { id: "b", startedAt: "x" }] }));
    expect(episodes().history().map((episode) => episode.id)).toEqual(["a"]);
    writeFileSync(file, "{not json");
    expect(episodes().history()).toEqual([]);
  });
});
