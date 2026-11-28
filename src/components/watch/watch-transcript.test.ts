import { describe, expect, it, vi } from "vitest";

import { NOT_HEARING_MS, SAMPLE_MS, WatchTranscript, type TranscriptView, type WatchTranscriptDeps } from "./watch-transcript";

const THREAD = { botId: "chibi", threadId: "t1" };

/** A fake Atomic Dictation bridge, player and server on a hand-driven clock. */
function harness(options: { support?: WatchAudioSupport; source?: string; seen?: boolean; live?: (body: any) => { status: number; body: Record<string, unknown> } } = {}) {
  let now = 1_000_000;
  let tick: (() => void) | null = null;
  let listener: ((message: WatchAudioMessage) => void) | null = null;
  const player = { time: 60, rate: 1, isPlaying: true };
  const posts: Array<{ path: string; body: any }> = [];
  const views: TranscriptView[] = [];
  let seen = options.seen ?? true;
  const bridge = {
    watchAudioSupport: vi.fn(async () => options.support ?? "ok"),
    watchAudioStart: vi.fn(async () => "ok" as const),
    watchAudioStop: vi.fn(async () => undefined),
    onWatchAudio: vi.fn((cb: (message: WatchAudioMessage) => void) => {
      listener = cb;
      return () => { listener = null; };
    }),
  };
  const deps: WatchTranscriptDeps = {
    bridge,
    post: async (path, body) => {
      posts.push({ path, body });
      if (path.endsWith("/transcript")) return { status: 200, body: { source: options.source ?? ((body as any).onDevice ? "on-device" : "none") } };
      return options.live?.(body) ?? { status: 200, body: { segments: 1 } };
    },
    player: () => ({ currentTime: () => player.time, playbackRate: () => player.rate, playing: () => player.isPlaying }),
    now: () => now,
    every: (_ms, run) => {
      tick = run;
      return () => { tick = null; };
    },
    firstUseSeen: () => seen,
    markFirstUseSeen: () => { seen = true; },
    onChange: (view) => views.push(view),
  };
  const transcript = new WatchTranscript(THREAD, deps);
  /** Let `ms` of wall time pass with the video playing at its rate. */
  const advance = (ms: number) => {
    for (let passed = 0; passed < ms; passed += SAMPLE_MS) {
      now += SAMPLE_MS;
      if (player.isPlaying) player.time += (SAMPLE_MS / 1_000) * player.rate;
      tick?.();
    }
  };
  const emit = (message: WatchAudioMessage) => listener?.(message);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  return { transcript, bridge, posts, views, player, advance, emit, settle, now: () => now, seen: () => seen };
}

describe("WatchTranscript", () => {
  it("asks for on-device speech only when this computer can hear the player", async () => {
    const mac = harness();
    await mac.transcript.open();
    expect(mac.posts[0]).toEqual({ path: "/api/watch-along/transcript", body: { ...THREAD, onDevice: true } });
    for (const support of ["platform", "intel", "os-too-old", "not-built"] as const) {
      const other = harness({ support });
      await other.transcript.open();
      expect(other.posts[0].body.onDevice).toBe(false);
      expect(other.transcript.current()).toEqual({ source: "none", notice: null });
      expect(other.bridge.watchAudioStart).not.toHaveBeenCalled();
    }
  });

  it("does not listen when the session uses another source", async () => {
    const page = harness({ source: "public-transcript" });
    await page.transcript.open();
    expect(page.transcript.current()).toEqual({ source: "public-transcript", notice: null });
    expect(page.bridge.watchAudioStart).not.toHaveBeenCalled();
  });

  it("explains the permission once before the first listen, then starts on the person's click", async () => {
    const h = harness({ seen: false });
    await h.transcript.open();
    expect(h.transcript.current()).toEqual({ source: "on-device", notice: "first-use" });
    expect(h.bridge.watchAudioStart).not.toHaveBeenCalled();
    await h.transcript.listen();
    expect(h.bridge.watchAudioStart).toHaveBeenCalledTimes(1);
    expect(h.seen()).toBe(true);
    expect(h.transcript.current().notice).toBeNull();
  });

  it("stamps each heard phrase with the second of video it came from and sends it", async () => {
    const h = harness();
    await h.transcript.open();
    h.advance(5_000);
    // Heard 3 to 1 seconds ago on the wall clock, while the video played at 1x from 60 s.
    h.emit({ type: "heard" });
    h.emit({ type: "segment", text: "hello there", startWallMs: h.now() - 3_000, endWallMs: h.now() - 1_000 });
    await h.settle();
    expect(h.posts.at(-1)).toEqual({ path: "/api/watch-along/live-transcript", body: { ...THREAD, segments: [{ startMs: 62_000, endMs: 64_000, text: "hello there" }] } });
  });

  it("follows the playback speed", async () => {
    const h = harness();
    await h.transcript.open();
    h.player.rate = 2;
    h.advance(4_000);
    h.emit({ type: "segment", text: "fast", startWallMs: h.now() - 2_000, endWallMs: h.now() - 1_000 });
    await h.settle();
    expect(h.posts.at(-1)!.body.segments).toEqual([{ startMs: 64_000, endMs: 66_000, text: "fast" }]);
  });

  it("drops a phrase from before the timeline began instead of guessing", async () => {
    const h = harness();
    await h.transcript.open();
    h.emit({ type: "segment", text: "too early", startWallMs: h.now() - 60_000, endWallMs: h.now() - 59_000 });
    await h.settle();
    expect(h.posts.filter((post) => post.body.segments)).toEqual([]);
  });

  it("says it is not hearing the video after twenty seconds of silent playback, once", async () => {
    const h = harness();
    await h.transcript.open();
    h.advance(NOT_HEARING_MS - SAMPLE_MS);
    expect(h.transcript.current().notice).toBeNull();
    h.advance(SAMPLE_MS);
    expect(h.transcript.current().notice).toBe("not-hearing");
    h.advance(NOT_HEARING_MS);
    expect(h.posts.filter((post) => post.body.failure === "no-audio")).toHaveLength(1);
    h.emit({ type: "heard" });
    expect(h.transcript.current().notice).toBeNull();
  });

  it("does not count paused time as silence", async () => {
    const h = harness();
    await h.transcript.open();
    h.player.isPlaying = false;
    h.advance(NOT_HEARING_MS * 2);
    expect(h.transcript.current().notice).toBeNull();
  });

  it("says a speech model is missing, and counts it", async () => {
    const h = harness();
    await h.transcript.open();
    h.emit({ type: "end", reason: "model-missing" });
    await h.settle();
    expect(h.transcript.current()).toEqual({ source: "on-device", notice: "model-missing" });
    expect(h.posts.at(-1)!.body).toEqual({ ...THREAD, failure: "model-missing" });
  });

  it("stops listening when the server says on-device speech was switched off", async () => {
    const h = harness({ live: () => ({ status: 409, body: { stop: "switched-off" } }) });
    await h.transcript.open();
    h.advance(2_000);
    h.emit({ type: "segment", text: "x", startWallMs: h.now() - 1_000, endWallMs: h.now() - 500 });
    await h.settle();
    expect(h.bridge.watchAudioStop).toHaveBeenCalled();
    expect(h.transcript.current().notice).toBe("switched-off");
    h.emit({ type: "segment", text: "after", startWallMs: h.now() - 400, endWallMs: h.now() - 300 });
    await h.settle();
    expect(h.posts.filter((post) => post.body.segments?.[0]?.text === "after")).toEqual([]);
  });

  it("stops the listener when the view closes and ignores anything after", async () => {
    const h = harness();
    await h.transcript.open();
    h.transcript.close();
    expect(h.bridge.watchAudioStop).toHaveBeenCalledTimes(1);
    const before = h.views.length;
    h.emit({ type: "end", reason: "helper-exited" });
    expect(h.views.length).toBe(before);
  });
});
