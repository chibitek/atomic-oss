// Atomic Live's hands-free voice: listens while Atomic Live waits or works, submits
// each spoken turn once, and never listens while paused or muted.
import { describe, expect, it } from "vitest";
import {
  BACKOFF_MS, DUPLICATE_WINDOW_MS, MAX_QUICK_FAILURES, QUICK_END_MS, RELISTEN_MS, ATOMIC_LIVE_ENDPOINT_MS, ATOMIC_LIVE_SPEECH_OWNER,
  createAtomicLiveVoice, meaningfulSpeech,
  type AtomicLiveMicView, type AtomicLiveSpeechEnd, type AtomicLiveSpeechLine,
} from "./atomic-live-voice";

const OWNER = ATOMIC_LIVE_SPEECH_OWNER;

function harness(options: { startFails?: boolean } = {}) {
  let clock = 10_000;
  const starts: Array<{ endpointMs: number; owner: string }> = [];
  let stops = 0;
  let onLine: ((line: AtomicLiveSpeechLine) => void) | null = null;
  let onEnd: ((info: AtomicLiveSpeechEnd) => void) | null = null;
  const pending: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const submitted: string[] = [];
  const views: AtomicLiveMicView[] = [];
  const voice = createAtomicLiveVoice({
    speech: {
      speechStart: async (o) => { starts.push(o); if (options.startFails) throw new Error("no helper"); },
      speechStop: async () => { stops++; },
      onSpeechTranscript: (cb) => { onLine = cb; return () => { onLine = null; }; },
      onSpeechEnd: (cb) => { onEnd = cb; return () => { onEnd = null; }; },
    },
    submit: (text) => submitted.push(text),
    onChange: (view) => views.push(view),
    now: () => clock,
    timers: {
      setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; pending.push(t); return t; },
      clearTimeout: (t) => { if (t) (t as { cleared: boolean }).cleared = true; },
    },
  });
  return {
    voice, starts, submitted, views,
    stops: () => stops,
    subscribed: () => onLine !== null && onEnd !== null,
    tick: (ms: number) => { clock += ms; },
    say: (text: string, partial = true, owner = OWNER) => onLine?.({ text, partial, owner }),
    end: (info: Partial<AtomicLiveSpeechEnd> = {}) => onEnd?.({ code: 0, reason: "completed", owner: OWNER, ...info }),
    /** Run every timer that is due (all of them: the fakes have no clock). */
    runTimers: () => {
      const due = pending.splice(0).filter((t) => !t.cleared);
      for (const t of due) t.fn();
      return due.map((t) => t.ms);
    },
    mic: () => voice.view().mic,
  };
}

/** One spoken turn: partial words, then the endpointer's silence ends it. */
function turn(h: ReturnType<typeof harness>, text: string, ms = 2_500) {
  h.say(text.slice(0, 4));
  h.say(text);
  h.tick(ms);
  h.end();
}

describe("meaningfulSpeech", () => {
  it("drops silence, noise and filler-only turns", () => {
    expect(meaningfulSpeech("")).toBeNull();
    expect(meaningfulSpeech("  ...  ")).toBeNull();
    expect(meaningfulSpeech("Um.")).toBeNull();
    expect(meaningfulSpeech("uh, hmm")).toBeNull();
    expect(meaningfulSpeech(" scroll   down ")).toBe("scroll down");
    expect(meaningfulSpeech("Open up Codex.")).toBe("Open up Codex.");
  });
});

describe("createAtomicLiveVoice", () => {
  it("starts listening on its own with Atomic's speech helper and a short silence endpoint", () => {
    const h = harness();
    h.voice.start();
    expect(h.subscribed()).toBe(true);
    expect(h.starts).toEqual([{ endpointMs: ATOMIC_LIVE_ENDPOINT_MS, owner: OWNER }]);
    expect(ATOMIC_LIVE_ENDPOINT_MS).toBeGreaterThanOrEqual(700);
    expect(ATOMIC_LIVE_ENDPOINT_MS).toBeLessThanOrEqual(900);
    expect(h.mic()).toBe("listening");
  });

  it("shows the words as they are heard, then submits the turn when the silence ends it", () => {
    const h = harness();
    h.voice.start();
    h.say("All right");
    expect(h.voice.view()).toEqual({ mic: "hearing", heard: "All right" });
    turn(h, "All right, open up calendar.");
    expect(h.submitted).toEqual(["All right, open up calendar."]);
    expect(h.voice.view()).toEqual({ mic: "listening", heard: "" });
    expect(h.runTimers()).toEqual([RELISTEN_MS]);
    expect(h.starts).toHaveLength(2);
  });

  it("keeps listening through silent turns and ignores noise", () => {
    const h = harness();
    h.voice.start();
    h.tick(60_000);
    h.end({ code: 1, reason: "helper-exited" });
    turn(h, "um");
    expect(h.submitted).toEqual([]);
    h.runTimers();
    expect(h.mic()).toBe("listening");
  });

  it("drops an immediate repeat of the same words but not a later one", () => {
    const h = harness();
    h.voice.start();
    turn(h, "Scroll down.", 300);
    h.runTimers();
    turn(h, "scroll down", 300);
    h.runTimers();
    expect(h.submitted).toEqual(["Scroll down."]);
    h.tick(DUPLICATE_WINDOW_MS);
    turn(h, "scroll down");
    expect(h.submitted).toEqual(["Scroll down.", "scroll down"]);
  });

  it("stops listening while paused and starts again on resume", () => {
    const h = harness();
    h.voice.start();
    h.voice.setSession("paused");
    expect(h.stops()).toBe(1);
    expect(h.mic()).toBe("paused");
    h.say("this is a private conversation");
    expect(h.voice.view().heard).toBe("");
    h.voice.setSession("active");
    expect(h.starts).toHaveLength(2);
    expect(h.mic()).toBe("listening");
  });

  it("keeps listening while the bot works so stop and wait still work", () => {
    const h = harness();
    h.voice.start();
    h.voice.setSession("working");
    expect(h.stops()).toBe(0);
    turn(h, "stop");
    expect(h.submitted).toEqual(["stop"]);
  });

  it("mutes and unmutes", () => {
    const h = harness();
    h.voice.start();
    h.voice.mute();
    expect(h.mic()).toBe("muted");
    expect(h.stops()).toBe(1);
    h.voice.setSession("active");
    expect(h.starts).toHaveLength(1);
    h.voice.unmute();
    expect(h.starts).toHaveLength(2);
    expect(h.mic()).toBe("listening");
  });

  it("falls back to typing when access is denied, and retries on request", () => {
    const h = harness();
    h.voice.start();
    h.end({ code: 1, reason: "mic-not-authorized" });
    expect(h.mic()).toBe("denied");
    expect(h.runTimers()).toEqual([]);
    h.voice.retry();
    expect(h.starts).toHaveLength(2);
    expect(h.mic()).toBe("listening");
  });

  it("says voice is unavailable on a computer without the speech helper", () => {
    const h = harness();
    h.voice.start();
    h.end({ code: 2, reason: "unsupported-platform" });
    expect(h.mic()).toBe("unavailable");
    expect(h.runTimers()).toEqual([]);
  });

  it("backs off after a failed start and gives up after repeated quick failures", async () => {
    const h = harness({ startFails: true });
    h.voice.start();
    for (let i = 1; i < MAX_QUICK_FAILURES; i++) {
      await Promise.resolve();
      expect(h.runTimers()).toEqual([BACKOFF_MS]);
    }
    await Promise.resolve();
    expect(h.mic()).toBe("unavailable");
    expect(h.starts).toHaveLength(MAX_QUICK_FAILURES);
    expect(QUICK_END_MS).toBeGreaterThan(ATOMIC_LIVE_ENDPOINT_MS);
  });

  it("ignores speech from a call or composer dictation and yields the mic to it", () => {
    const h = harness();
    h.voice.start();
    h.say("dictating an email", true, "");
    expect(h.voice.view().heard).toBe("");
    h.end({ owner: undefined, code: 0 });
    expect(h.submitted).toEqual([]);
    expect(h.mic()).toBe("muted");
    h.voice.unmute();
    expect(h.starts).toHaveLength(2);
  });

  it("submits spoken turns and stays unmuted when events carry the owner the speech helper echoes", () => {
    // The main process echoes the owner only if speechOwner() accepts it; a
    // stripped owner (undefined) reads as another voice feature taking the mic.
    const h = harness();
    h.voice.start();
    h.say("open up");
    h.tick(3_000);
    h.end();
    expect(h.submitted).toEqual(["open up"]);
    expect(h.mic()).not.toBe("muted");
    h.runTimers();
    expect(h.starts).toHaveLength(2);
    turn(h, "scroll down");
    expect(h.submitted).toEqual(["open up", "scroll down"]);
    expect(h.mic()).toBe("listening");
    expect(h.views.some((v) => v.mic === "muted")).toBe(false);
  });

  it("goes muted when the speech helper strips the owner from its end event", () => {
    const h = harness();
    h.voice.start();
    h.say("open up");
    h.tick(3_000);
    h.end({ owner: undefined });
    expect(h.submitted).toEqual([]);
    expect(h.mic()).toBe("muted");
  });

  it("stops the mic and unsubscribes when Atomic Live turns off", () => {
    const h = harness();
    h.voice.start();
    h.voice.stop();
    expect(h.stops()).toBe(1);
    expect(h.subscribed()).toBe(false);
    expect(h.voice.view()).toEqual({ mic: "off", heard: "" });
    h.voice.setSession("active");
    expect(h.starts).toHaveLength(1);
  });
});
