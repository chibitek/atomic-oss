import { describe, expect, it } from "vitest";

import type { TranscriptSegment } from "./transcript-sources.ts";
import { addRange, cutWindows, mergeWindows, WINDOW_MAX_MS, WINDOW_MIN_MS, WindowClock, type WatchWindow } from "./windows.ts";

/** Caption lines of `lineMs` each from 0 to `totalMs`; every fifth ends a sentence. */
function captions(totalMs: number, lineMs = 5_000): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (let start = 0, n = 0; start < totalMs; start += lineMs, n += 1) {
    segments.push({ startMs: start, endMs: Math.min(totalMs, start + lineMs), text: `line ${n}${n % 5 === 4 ? "." : ""}` });
  }
  return segments;
}

describe("cutWindows", () => {
  it("cuts 20 to 30 s windows by video time, closing at a sentence end past the target", () => {
    const windows = cutWindows(captions(10 * 60_000));
    for (const window of windows.slice(0, -1)) {
      const length = window.endMs - window.startMs;
      expect(length).toBeGreaterThanOrEqual(WINDOW_MIN_MS);
      expect(length).toBeLessThanOrEqual(WINDOW_MAX_MS);
    }
    expect(windows[0]).toMatchObject({ index: 0, startMs: 0, endMs: 25_000 });
    expect(windows[0]!.text).toBe("line 0 line 1 line 2 line 3 line 4.");
    expect(windows.map((window) => window.index)).toEqual(windows.map((_, i) => i));
  });

  it("closes before the maximum when no sentence ends", () => {
    const segments = Array.from({ length: 20 }, (_, n) => ({ startMs: n * 7_000, endMs: n * 7_000 + 7_000, text: `words ${n}` }));
    const windows = cutWindows(segments);
    expect(windows[0]).toMatchObject({ startMs: 0, endMs: 28_000 });
    for (const window of windows) expect(window.endMs - window.startMs).toBeLessThanOrEqual(WINDOW_MAX_MS);
  });

  it("starts a new window after a long silence and keeps an over-long line on its own", () => {
    const windows = cutWindows([
      { startMs: 0, endMs: 5_000, text: "intro." },
      { startMs: 60_000, endMs: 65_000, text: "after the music" },
      { startMs: 70_000, endMs: 110_000, text: "one very long caption" },
    ]);
    expect(windows.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 5_000], [60_000, 65_000], [70_000, 110_000]]);
  });

  it("keeps a short trailing window open while a live source is still adding", () => {
    const segments = captions(36_000);
    expect(cutWindows(segments, { final: false }).map((window) => window.endMs)).toEqual([25_000]);
    expect(cutWindows(segments).map((window) => window.endMs)).toEqual([25_000, 36_000]);
  });

  it("merges windows the budget held back into one wider window", () => {
    const [a, b] = cutWindows(captions(60_000));
    expect(mergeWindows([a!, b!])).toMatchObject({ index: 0, startMs: a!.startMs, endMs: b!.endMs, text: `${a!.text} ${b!.text}` });
  });
});

describe("addRange", () => {
  it("merges touching ranges and ignores empty ones", () => {
    expect(addRange(addRange([[0, 10]], [10, 20]), [30, 40])).toEqual([[0, 20], [30, 40]]);
    expect(addRange([[0, 10]], [5, 5])).toEqual([[0, 10]]);
  });
});

/** Play `seconds` of wall time at `rate`, reporting once a second. */
function play(clock: WindowClock, from: { positionMs: number; wallMs: number }, rate: number, seconds: number) {
  const due: Array<{ window: WatchWindow; wallMs: number; positionMs: number }> = [];
  let { positionMs, wallMs } = from;
  for (let tick = 0; tick < seconds; tick += 1) {
    positionMs += 1_000 * rate;
    wallMs += 1_000;
    for (const window of clock.report({ positionMs, wallMs, rate, playing: true }).due) due.push({ window, wallMs, positionMs });
  }
  return { due, at: { positionMs, wallMs } };
}

describe("WindowClock", () => {
  const windows = cutWindows(captions(5 * 60_000));

  it.each([0.5, 1, 1.5, 2])("at %sx, each window is due once, in order, within a second of video past its end", (rate) => {
    const clock = new WindowClock(windows);
    clock.report({ positionMs: 0, wallMs: 0, rate, playing: true });
    const { due } = play(clock, { positionMs: 0, wallMs: 0 }, rate, Math.ceil(300 / rate) + 2);
    expect(due.map((item) => item.window.index)).toEqual(windows.map((window) => window.index));
    for (const item of due) expect(item.positionMs - item.window.endMs).toBeLessThan(1_000 * rate + 1);
    expect(clock.skipped()).toEqual([]);
  });

  it("at 2x, windows close twice as often in wall time as at 1x", () => {
    const wallFor = (rate: number) => {
      const clock = new WindowClock(windows);
      clock.report({ positionMs: 0, wallMs: 0, rate, playing: true });
      return play(clock, { positionMs: 0, wallMs: 0 }, rate, 120).due.length;
    };
    expect(wallFor(2)).toBeGreaterThanOrEqual(wallFor(1) * 2 - 1);
  });

  it("does not repeat windows after a seek back, and lists a seek forward as skipped", () => {
    const clock = new WindowClock(windows);
    clock.report({ positionMs: 0, wallMs: 0, rate: 1, playing: true });
    const first = play(clock, { positionMs: 0, wallMs: 0 }, 1, 60);
    const seen = first.due.map((item) => item.window.index);
    clock.report({ positionMs: 10_000, wallMs: 61_000, rate: 1, playing: true });
    const again = play(clock, { positionMs: 10_000, wallMs: 61_000 }, 1, 45);
    expect(again.due.map((item) => item.window.index).filter((index) => seen.includes(index))).toEqual([]);
    const jump = clock.report({ positionMs: 200_000, wallMs: 107_000, rate: 1, playing: true });
    expect(jump.due).toEqual([]);
    expect(jump.skipped.length).toBeGreaterThan(0);
    expect(clock.skipped()).toEqual([[55_000, 200_000]]);
  });

  it("does not call the start of a link with a start time a skip", () => {
    const clock = new WindowClock(windows);
    clock.report({ positionMs: 90_000, wallMs: 0, rate: 1, playing: true });
    const step = clock.report({ positionMs: 91_000, wallMs: 1_000, rate: 1, playing: true });
    expect(step).toEqual({ due: [], skipped: [] });
  });

  it("does not count time while paused as watching", () => {
    const clock = new WindowClock(windows);
    clock.report({ positionMs: 0, wallMs: 0, rate: 1, playing: false });
    expect(clock.report({ positionMs: 30_000, wallMs: 60_000, rate: 1, playing: false }).skipped.length).toBeGreaterThan(0);
  });
});
