import { describe, expect, it } from "vitest";

import { isSpeechFailure, liveSegments, MAX_LIVE_SEGMENTS, MAX_LIVE_TEXT, onDeviceSpeechProvider } from "./on-device-speech.ts";

describe("liveSegments", () => {
  it("keeps whole-millisecond segments inside a video, trimmed", () => {
    expect(liveSegments([{ startMs: 0, endMs: 2_500, text: " hello there " }])).toEqual([{ startMs: 0, endMs: 2_500, text: "hello there" }]);
    expect(liveSegments([{ startMs: 7, endMs: 7, text: "x", extra: true }])).toEqual([{ startMs: 7, endMs: 7, text: "x" }]);
  });

  it("refuses the whole batch when any segment is wrong", () => {
    const ok = { startMs: 0, endMs: 1, text: "x" };
    for (const batch of [
      null, {}, [], [null], [[ok]], [ok, { ...ok, startMs: -1 }], [{ ...ok, endMs: -1 }], [{ ...ok, startMs: 1.5 }],
      [{ ...ok, text: "" }], [{ ...ok, text: 7 }], [{ ...ok, text: "a".repeat(MAX_LIVE_TEXT + 1) }],
      [{ ...ok, endMs: 24 * 60 * 60 * 1_000 + 1 }], Array.from({ length: MAX_LIVE_SEGMENTS + 1 }, () => ok),
    ]) {
      expect(liveSegments(batch)).toBeNull();
    }
  });
});

describe("onDeviceSpeechProvider", () => {
  it("answers live with no segments up front, and only where the desktop can hear the player", async () => {
    const provider = onDeviceSpeechProvider(true);
    expect(provider.id).toBe("on-device");
    expect(await provider.available({ videoId: "abcdefghijk" })).toBe(true);
    expect(await provider.fetch({ videoId: "abcdefghijk" })).toEqual({ source: "on-device", segments: [], live: true });
    expect(await onDeviceSpeechProvider(false).available({ videoId: "abcdefghijk" })).toBe(false);
  });

  it("knows its failure reasons", () => {
    expect(isSpeechFailure("model-missing")).toBe(true);
    expect(isSpeechFailure("anything else")).toBe(false);
  });
});
