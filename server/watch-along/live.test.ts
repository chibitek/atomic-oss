import { describe, expect, it } from "vitest";

import type { WatchMessageMeta } from "../../shared/watch-along.ts";
import { DEFAULT_WATCH_BUDGET } from "./budget.ts";
import { WatchLiveSession, type LiveDeps, type LiveSessionInit, type WatchTurnMessage } from "./live.ts";
import type { TranscriptSegment } from "./transcript-sources.ts";

/** A recorded-style transcript: 5 s caption lines, each with new words, a
 * sentence every 25 s, a repo at 0:40 and a stretch of music at 1:15. */
function transcript(totalS = 180): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (let s = 0, n = 0; s < totalS; s += 5, n += 1) {
    const text = s >= 75 && s < 100 ? "[Music]"
      : s === 40 ? "the code is at github.com/acme/agent-kit."
      : `alpha${n} bravo${n} charlie${n} delta${n} echo${n}${n % 5 === 4 ? "." : ""}`;
    segments.push({ startMs: s * 1000, endMs: (s + 5) * 1000, text });
  }
  return segments;
}

interface Harness {
  session: WatchLiveSession;
  prompts: string[];
  shown: Array<{ messageId: string; text: string; meta: WatchMessageMeta }>;
  clock: { now: number };
  flags: { busy: boolean; hipaa: boolean };
  replies: string[];
  settle(): Promise<void>;
}

type Source = ReturnType<LiveSessionInit["transcript"]>;

function harness(options: { liveCalls?: number; callsPerMinute?: number; segments?: TranscriptSegment[]; source?: () => Source } = {}): Harness {
  const fixed: Source = { source: "pasted", label: "Transcript you pasted", segments: options.segments ?? transcript() };
  const clock = { now: 0 };
  const flags = { busy: false, hipaa: false };
  const prompts: string[] = [];
  const shown: Harness["shown"] = [];
  const replies: string[] = [];
  const running: Array<Promise<unknown>> = [];
  let ids = 0;
  const deps: LiveDeps = {
    now: () => clock.now,
    gate: () => ({ models: !flags.hipaa, frames: !flags.hipaa, hipaa: flags.hipaa }),
    threadBusy: () => flags.busy,
    newId: () => `call-${++ids}`,
    runComment: (prompt, meta) => {
      prompts.push(prompt);
      const reply = replies.shift() ?? `Comment for ${meta.atMs}.`;
      const messages: WatchTurnMessage[] = [
        { id: `${meta.callId}-tool`, role: "bot", kind: "activity" },
        { id: `${meta.callId}-text`, role: "bot", kind: "text", text: reply },
      ];
      const call = Promise.resolve(messages);
      running.push(call);
      return call;
    },
    show: (messageId, text, meta) => { shown.push({ messageId, text, meta }); },
  };
  const session = new WatchLiveSession({
    videoId: "abcdefghijk",
    lens: "learner",
    transcript: options.source ?? (() => fixed),
    limits: { ...DEFAULT_WATCH_BUDGET, liveCalls: options.liveCalls ?? 60, callsPerMinute: options.callsPerMinute ?? 3 },
  }, deps);
  const settle = async () => {
    while (running.length) await running.shift();
    await new Promise((done) => setTimeout(done, 0));
  };
  return { session, prompts, shown, clock, flags, replies, settle };
}

/** Play from `fromS` for `seconds` of wall time at `rate`, a report a second. */
async function play(h: Harness, fromS: number, seconds: number, rate = 1) {
  let position = fromS * 1000;
  h.session.report({ positionMs: position, rate, playing: true });
  for (let tick = 0; tick < seconds; tick += 1) {
    h.clock.now += 1000;
    position += 1000 * rate;
    h.session.report({ positionMs: position, rate, playing: true });
    await h.settle();
  }
  return position;
}

describe("WatchLiveSession", () => {
  it("comments once per window with something new, stamped with the window's second, and skips the music", async () => {
    const h = harness();
    await play(h, 0, 140);
    const atSeconds = h.shown.map((item) => item.meta.atMs / 1000);
    expect(atSeconds).toEqual([0, 25, 50, 105]);
    expect(h.shown[0]).toMatchObject({ messageId: "call-1-text", text: "Comment for 0.", meta: { kind: "comment", shown: true, windowStartMs: 0, windowEndMs: 25_000 } });
    expect(h.session.telemetry()).toMatchObject({ windows: 5, skippedNovelty: 1, comments: 4 });
  });

  it("sends the window and the running notes, never the whole transcript", async () => {
    const h = harness();
    await play(h, 0, 55);
    expect(h.prompts[1]).toContain("alpha5 bravo5");
    expect(h.prompts[1]).not.toContain("alpha0 bravo0");
    expect(h.prompts[1]).toContain("Your comments so far:\n0:00 Comment for 0.");
  });

  it("A6: lists the repo once as a detection", async () => {
    const h = harness();
    await play(h, 0, 55);
    expect(h.session.state().detections).toEqual([{ kind: "github-repo", value: "acme/agent-kit", atMs: 40_000, from: "transcript" }]);
  });

  it("A8: with a budget of 3 live calls, the fourth window gets no call and the state says why", async () => {
    const h = harness({ liveCalls: 3, segments: transcript(180).map((segment) => segment.text === "[Music]" ? { ...segment, text: `music gone${segment.startMs} new${segment.startMs} words${segment.startMs} here${segment.startMs} more${segment.startMs} still${segment.startMs} again${segment.startMs} yes${segment.startMs}` } : segment) });
    await play(h, 0, 140);
    expect(h.prompts).toHaveLength(3);
    expect(h.session.state()).toMatchObject({ stopped: "budget", budget: { used: { liveCalls: 3 }, liveExhausted: true, warn: true } });
  });

  it("A11: at 2x the calls stay under the per-minute cap; held windows go out merged", async () => {
    const h = harness({ callsPerMinute: 2 });
    await play(h, 0, 90, 2);
    expect(h.prompts.length).toBeLessThanOrEqual(4);
    expect(h.shown.some((item) => (item.meta.windowEndMs! - item.meta.windowStartMs!) > 30_000)).toBe(true);
  });

  it("makes no call while paused, and catches up when play resumes", async () => {
    const h = harness();
    h.flags.busy = true;
    await play(h, 0, 26);
    h.flags.busy = false;
    h.clock.now += 1000;
    h.session.report({ positionMs: 26_000, rate: 1, playing: false });
    await h.settle();
    expect(h.prompts).toEqual([]);
    h.clock.now += 1000;
    h.session.report({ positionMs: 26_000, rate: 1, playing: true });
    await h.settle();
    expect(h.prompts).toHaveLength(1);
  });

  it("waits while the person's question runs on the thread", async () => {
    const h = harness();
    h.flags.busy = true;
    await play(h, 0, 30);
    expect(h.prompts).toEqual([]);
    h.flags.busy = false;
    h.clock.now += 1000;
    h.session.report({ positionMs: 31_000, rate: 1, playing: true });
    await h.settle();
    expect(h.prompts).toHaveLength(1);
  });

  it("A10: makes no call in HIPAA mode and says so", async () => {
    const h = harness();
    h.flags.hipaa = true;
    await play(h, 0, 60);
    expect(h.prompts).toEqual([]);
    expect(h.session.state()).toMatchObject({ hipaa: true, stopped: "hipaa" });
  });

  it("never shows a reply that fails validation, and keeps the claim card when it holds", async () => {
    const h = harness();
    h.replies.push("SKIP", 'Worth trying.\nCLAIM: "alpha5 bravo5 charlie5" | plausible | Not shown yet.');
    await play(h, 0, 55);
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0]).toMatchObject({ text: "Worth trying.", meta: { atMs: 25_000, claim: { quote: "alpha5 bravo5 charlie5", verdict: "plausible" } } });
    expect(h.session.telemetry().dropped).toBe(1);
  });

  it("follows a transcript that arrives late and grows while on-device speech hears more", async () => {
    let live: Source = null;
    const h = harness({ source: () => live });
    h.session.report({ positionMs: 0, rate: 1, playing: true });
    expect(h.session.state().transcript).toEqual({ source: "none", label: "" });
    const heard = transcript(60);
    live = { source: "on-device", label: "Transcript from speech recognition on this Mac", segments: heard.slice(0, 3) };
    await play(h, 0, 26);
    expect(h.prompts).toEqual([]);
    // SessionTranscripts.appendLive replaces the array as segments arrive.
    live = { ...live, segments: heard.slice(0, 8) };
    h.clock.now += 1000;
    h.session.report({ positionMs: 27_000, rate: 1, playing: true });
    await h.settle();
    expect(h.prompts).toHaveLength(1);
    expect(h.shown[0]!.meta).toMatchObject({ windowStartMs: 0, windowEndMs: 25_000 });
  });

  it("starts the summary once, stops commentary, and reports how it went", async () => {
    const h = harness();
    await play(h, 0, 26);
    expect(h.session.beginSummary()).toBe(true);
    expect(h.session.beginSummary()).toBe(false);
    expect(h.session.state().summary).toEqual({ status: "writing" });
    const calls = h.prompts.length;
    await play(h, 26, 60);
    expect(h.prompts).toHaveLength(calls);
    h.session.finishSummary({ status: "done", nexus: "saved" });
    expect(h.session.state().summary).toEqual({ status: "done", nexus: "saved" });
    expect(h.session.comments()).toEqual([{ atMs: 0, text: "Comment for 0." }]);
  });

  it("gives a call back when the turn could not start", async () => {
    const h = harness();
    const failing = new WatchLiveSession({
      videoId: "abcdefghijk", lens: "learner",
      transcript: () => ({ source: "pasted", label: "", segments: transcript() }), limits: DEFAULT_WATCH_BUDGET,
    }, {
      now: () => h.clock.now, gate: () => ({ models: true, frames: true, hipaa: false }), threadBusy: () => false, newId: () => "x",
      runComment: () => Promise.reject(new Error("engines resting")), show: () => undefined,
    });
    failing.report({ positionMs: 0, rate: 1, playing: true });
    h.clock.now += 1000;
    failing.report({ positionMs: 26_000, rate: 26, playing: true });
    await new Promise((done) => setTimeout(done, 0));
    expect(failing.state()).toMatchObject({ budget: { used: { liveCalls: 0 } }, commenting: false });
  });
  it("leaves a newer call alone when one that outlived its timeout fails late", async () => {
    const h = harness();
    const calls: Array<{ reject(error: Error): void }> = [];
    const session = new WatchLiveSession({
      videoId: "abcdefghijk", lens: "learner",
      transcript: () => ({ source: "pasted", label: "", segments: transcript(600) }), limits: DEFAULT_WATCH_BUDGET,
    }, {
      now: () => h.clock.now, gate: () => ({ models: true, frames: true, hipaa: false }), threadBusy: () => false, newId: () => "x",
      runComment: () => new Promise((_resolve, reject) => { calls.push({ reject }); }), show: () => undefined,
    });
    session.report({ positionMs: 0, rate: 1, playing: true });
    h.clock.now += 1000;
    session.report({ positionMs: 26_000, rate: 26, playing: true });
    expect(calls).toHaveLength(1);

    h.clock.now += 4 * 60_000;
    session.report({ positionMs: 300_000, rate: 1, playing: true });
    expect(calls).toHaveLength(2);

    calls[0]!.reject(new Error("gave up"));
    await new Promise((done) => setTimeout(done, 0));
    expect(calls).toHaveLength(2);
    expect(session.state()).toMatchObject({ budget: { used: { liveCalls: 1 } }, commenting: true });
  });
});
