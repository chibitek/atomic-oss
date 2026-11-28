import { describe, expect, it } from "vitest";

import { PlayerTimeline } from "./watch-timeline";

describe("PlayerTimeline", () => {
  it("knows nothing before its first sample", () => {
    const timeline = new PlayerTimeline();
    expect(timeline.videoMsAt(1_000)).toBeNull();
    timeline.record({ wallMs: 5_000, videoS: 10, rate: 1, playing: true });
    expect(timeline.videoMsAt(4_999)).toBeNull();
  });

  it("runs the video on at its rate between samples", () => {
    const timeline = new PlayerTimeline();
    timeline.record({ wallMs: 0, videoS: 10, rate: 1, playing: true });
    expect(timeline.videoMsAt(2_500)).toBe(12_500);
    timeline.record({ wallMs: 3_000, videoS: 13, rate: 2, playing: true });
    expect(timeline.videoMsAt(4_000)).toBe(15_000);
  });

  it("holds still while paused", () => {
    const timeline = new PlayerTimeline();
    timeline.record({ wallMs: 0, videoS: 30, rate: 1, playing: false });
    expect(timeline.videoMsAt(9_000)).toBe(30_000);
  });

  it("does not smear a forward seek across the gap before the next sample", () => {
    const timeline = new PlayerTimeline();
    timeline.record({ wallMs: 0, videoS: 10, rate: 1, playing: false });
    timeline.record({ wallMs: 1_000, videoS: 10.2, rate: 1, playing: true });
    expect(timeline.videoMsAt(800)).toBe(10_000);
    expect(timeline.videoMsAt(1_500)).toBe(10_700);
  });

  it("maps audio heard before a backward seek to where it was heard", () => {
    const timeline = new PlayerTimeline();
    timeline.record({ wallMs: 0, videoS: 100, rate: 1, playing: true });
    timeline.record({ wallMs: 500, videoS: 100.5, rate: 1, playing: true });
    timeline.record({ wallMs: 1_000, videoS: 20, rate: 1, playing: true });
    expect(timeline.videoMsAt(700)).toBe(100_700);
    expect(timeline.videoMsAt(1_200)).toBe(20_200);
  });

  it("forgets samples older than two minutes but keeps one to start from", () => {
    const timeline = new PlayerTimeline();
    for (let wallMs = 0; wallMs <= 200_000; wallMs += 500) timeline.record({ wallMs, videoS: wallMs / 1_000, rate: 1, playing: true });
    expect(timeline.videoMsAt(10_000)).toBeNull();
    expect(timeline.videoMsAt(150_000)).toBe(150_000);
  });

  it("ignores samples that go back in wall time", () => {
    const timeline = new PlayerTimeline();
    timeline.record({ wallMs: 1_000, videoS: 5, rate: 1, playing: true });
    timeline.record({ wallMs: 500, videoS: 50, rate: 1, playing: true });
    expect(timeline.videoMsAt(1_000)).toBe(5_000);
  });
});
