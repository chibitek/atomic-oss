// The renderer's Atomic Live driver: HUD events reach the server, plans go to the
// bot as a normal message, Esc and Stop take the bot's hands off.
import { afterEach, describe, expect, it } from "vitest";
import {
  activeAtomicLive, createAtomicLiveDriver, atomicLiveApi, startAtomicLive, stopAtomicLive,
  type AtomicLiveBridge, type AtomicLiveEvent, type AtomicLiveSnapshot, type AtomicLiveText,
} from "./atomic-live";
import type { AtomicLiveMicView, AtomicLiveVoice, AtomicLiveVoiceDeps } from "./atomic-live-voice";

const snap = (over: Partial<AtomicLiveSnapshot> = {}): AtomicLiveSnapshot => ({
  botId: "bot-a", state: "active", pausedBy: null, lastAction: null, lastRefusal: null,
  startedAtMs: 1, screenChangedAtMs: null, instantCount: 0, plannedCount: 0, ...over,
});

const text: AtomicLiveText = {
  hud: {
    pause: "Pause", resume: "Resume", stop: "Stop", placeholder: "Say", send: "Send", mute: "Mute", unmute: "Unmute",
    retry: "Try again", listening: "Listening", muted: "Muted", micPaused: "Paused", micDenied: "Denied", micUnavailable: "Unavailable",
  },
  ready: "Ready", paused: "Paused", tookOver: "You took over", working: (bot) => bot + " is working", failed: "Failed",
};

function harness(answers: Record<string, unknown> = {}) {
  const requests: Array<[string, unknown]> = [];
  const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push([path, body]);
    const answer = answers[path];
    if (answer instanceof Error) throw answer;
    if (typeof answer === "function") return answer(body) as T;
    if (answer !== undefined) return answer as T;
    if (path.endsWith("/stop")) return snap({ botId: null, state: "off" }) as T;
    if (path.endsWith("/pause") || path.endsWith("/human-input")) return snap({ state: "paused" }) as T;
    return snap() as T;
  };
  let listener: ((event: AtomicLiveEvent) => void) | null = null;
  const statuses: unknown[] = [];
  const points: unknown[] = [];
  const calls: string[] = [];
  const bridge: AtomicLiveBridge = {
    show: async () => { calls.push("show"); return { width: 2880, height: 1800 }; },
    hide: async () => { calls.push("hide"); },
    status: async (status) => { statuses.push(status); },
    point: async (point) => { points.push(point); },
    botActed: async () => { calls.push("botActed"); },
    screen: async () => ({ width: 2880, height: 1800 }),
    onEvent: (cb) => { listener = cb; return () => { listener = null; calls.push("unsubscribe"); }; },
  };
  const sent: string[] = [];
  let interrupts = 0;
  const deps = {
    api: atomicLiveApi(fetcher), bridge, botId: "bot-a", botName: "Atlas", text,
    send: (message: string) => sent.push(message),
    interrupt: () => { interrupts++; },
  };
  return {
    deps, requests, statuses, points, calls, sent,
    interrupts: () => interrupts,
    fire: (event: AtomicLiveEvent) => listener?.(event),
    listening: () => listener !== null,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(async () => {
  await stopAtomicLive();
});

describe("createAtomicLiveDriver", () => {
  it("starts the server session, opens the HUD and listens", async () => {
    const h = harness();
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    expect(h.requests[0]).toEqual(["/api/atomic-live/start", { botId: "bot-a" }]);
    expect(h.calls).toContain("show");
    expect(h.listening()).toBe(true);
    expect(driver.view()).toEqual({ botId: "bot-a", state: "active", detail: "Ready" });
  });

  it("runs an instant command and points the overlay", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "instant", label: "Scrolled down", point: { x: 1440, y: 900 }, snapshot: snap({ instantCount: 1 }) } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "scroll down" });
    expect(h.requests.at(-1)).toEqual(["/api/atomic-live/utterance", { botId: "bot-a", text: "scroll down", screen: { width: 2880, height: 1800 } }]);
    expect(h.calls).toContain("botActed");
    expect(h.points).toEqual([{ x: 1440, y: 900, label: "Scrolled down" }]);
    expect(driver.view()).toMatchObject({ state: "active", detail: "Scrolled down" });
    expect(h.sent).toEqual([]);
  });

  it("sends a plan to the bot as a normal message and shows it working", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "plan", message: "reply to Dana\n\n(Atomic Live: ...)", snapshot: snap({ plannedCount: 1 }) } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "reply to Dana" });
    expect(h.sent).toEqual(["reply to Dana\n\n(Atomic Live: ...)"]);
    expect(driver.view()).toMatchObject({ state: "working", detail: "Atlas is working" });
    driver.botBusy(true);
    driver.botBusy(false);
    expect(driver.view()).toMatchObject({ state: "active", detail: "Ready" });
  });

  it("shows a refusal and sends nothing", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "refused", reason: "Atomic safety rules blocked this action (rm-root)", snapshot: snap() } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "type rm -rf /" });
    expect(driver.view().detail).toMatch(/rm-root/);
    expect(h.sent).toEqual([]);
  });

  it("Esc during the bot's turn pauses and interrupts it", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "plan", message: "m", snapshot: snap() } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "do the thing" });
    await driver.handle({ type: "pause", reason: "escape" });
    expect(h.requests.at(-1)).toEqual(["/api/atomic-live/pause", { reason: "escape" }]);
    expect(h.interrupts()).toBe(1);
    expect(driver.view()).toMatchObject({ state: "paused", detail: "Paused" });
  });

  it("the person taking over pauses; resume picks up", async () => {
    const h = harness();
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    h.fire({ type: "human" });
    await flush();
    expect(driver.view()).toMatchObject({ state: "paused", detail: "You took over" });
    await driver.handle({ type: "resume" });
    expect(driver.view()).toMatchObject({ state: "active" });
  });

  it("forwards screen changes", async () => {
    const h = harness();
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "screen-changed" });
    expect(h.requests.at(-1)).toEqual(["/api/atomic-live/screen-changed", {}]);
  });

  it("double Esc stops: server, HUD and the bot's turn", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "plan", message: "m", snapshot: snap() } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "do it" });
    await driver.handle({ type: "stop" });
    expect(h.requests.at(-1)?.[0]).toBe("/api/atomic-live/stop");
    expect(h.calls).toEqual(expect.arrayContaining(["hide", "unsubscribe"]));
    expect(h.interrupts()).toBe(1);
    expect(driver.view().state).toBe("off");
    await driver.handle({ type: "utterance", text: "scroll" });
    expect(h.requests.at(-1)?.[0]).toBe("/api/atomic-live/stop");
  });

  it("a spoken stop ends the session without a second server call", async () => {
    const h = harness({ "/api/atomic-live/utterance": { kind: "control", action: "stop", snapshot: snap({ botId: null, state: "off" }) } });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "stop" });
    expect(h.requests.filter(([path]) => path === "/api/atomic-live/stop")).toEqual([]);
    expect(h.calls).toContain("hide");
  });

  it("shows a server error on the HUD", async () => {
    const h = harness({ "/api/atomic-live/utterance": new Error("Computer use is not ready on this computer.") });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "copy" });
    expect(driver.view()).toMatchObject({ state: "active", detail: "Computer use is not ready on this computer." });
  });
});

describe("hands-free voice in the driver", () => {
  function withVoice(answers: Record<string, unknown> = {}) {
    const h = harness(answers);
    const mics: AtomicLiveMicView[] = [];
    const log: string[] = [];
    let voiceDeps: AtomicLiveVoiceDeps | null = null;
    const fakeVoice = (deps: AtomicLiveVoiceDeps): AtomicLiveVoice => {
      voiceDeps = deps;
      return {
        start: () => { log.push("start"); },
        stop: () => { log.push("stop"); },
        setSession: (state) => { log.push("session:" + state); },
        mute: () => { log.push("mute"); },
        unmute: () => { log.push("unmute"); },
        retry: () => { log.push("retry"); },
        view: () => ({ mic: "listening", heard: "" }),
      };
    };
    const speech = {
      speechStart: async () => {}, speechStop: async () => {},
      onSpeechTranscript: () => () => {}, onSpeechEnd: () => () => {},
    };
    h.deps.bridge.mic = async (view) => { mics.push(view); };
    const deps = { ...h.deps, speech, createVoice: fakeVoice };
    return { h, deps, mics, log, voice: () => voiceDeps! };
  }

  it("starts listening once Atomic Live is on and follows the session state", async () => {
    const v = withVoice();
    const driver = createAtomicLiveDriver(v.deps);
    await driver.start();
    expect(v.log).toEqual(["session:active", "start"]);
    await driver.handle({ type: "pause", reason: "escape" });
    expect(v.log.at(-1)).toBe("session:paused");
    await driver.handle({ type: "resume" });
    expect(v.log.at(-1)).toBe("session:active");
  });

  it("submits a spoken turn as an utterance with no keyboard", async () => {
    const v = withVoice({ "/api/atomic-live/utterance": { kind: "instant", label: "Opened calendar", point: null, snapshot: snap() } });
    const driver = createAtomicLiveDriver(v.deps);
    await driver.start();
    v.voice().submit("All right, open up calendar.");
    await flush();
    expect(v.h.requests.find(([path]) => path === "/api/atomic-live/utterance")?.[1]).toMatchObject({ botId: "bot-a", text: "All right, open up calendar." });
    expect(v.h.statuses).toContainEqual(expect.objectContaining({ state: "working", detail: "All right, open up calendar." }));
    expect(driver.view()).toMatchObject({ state: "active", detail: "Opened calendar" });
  });

  it("passes the HUD's mic buttons to the voice and its view to the HUD", async () => {
    const v = withVoice();
    const driver = createAtomicLiveDriver(v.deps);
    await driver.start();
    await driver.handle({ type: "mic", action: "mute" });
    await driver.handle({ type: "mic", action: "unmute" });
    await driver.handle({ type: "mic", action: "retry" });
    expect(v.log.slice(-3)).toEqual(["mute", "unmute", "retry"]);
    v.voice().onChange({ mic: "hearing", heard: "scroll" });
    expect(v.mics).toEqual([{ mic: "hearing", heard: "scroll" }]);
  });

  it("turns the mic off when Atomic Live stops", async () => {
    const v = withVoice();
    const driver = createAtomicLiveDriver(v.deps);
    await driver.start();
    await driver.stop();
    expect(v.log).toContain("stop");
  });

  it("stays text only without the speech helper", async () => {
    const v = withVoice();
    const driver = createAtomicLiveDriver({ ...v.deps, speech: null });
    await driver.start();
    expect(v.log).toEqual([]);
  });
});

describe("one session for the app", () => {
  it("starting for another bot stops the first", async () => {
    const a = harness();
    const b = harness();
    await startAtomicLive(a.deps);
    expect(activeAtomicLive()?.botId).toBe("bot-a");
    await startAtomicLive({ ...b.deps, botId: "bot-b" });
    expect(a.calls).toContain("hide");
    expect(activeAtomicLive()?.botId).toBe("bot-b");
    await stopAtomicLive();
    expect(activeAtomicLive()).toBeNull();
  });

  it("a failed start leaves nothing active", async () => {
    const h = harness({ "/api/atomic-live/start": new Error("Bots cannot drive Atomic Live") });
    await expect(startAtomicLive(h.deps)).rejects.toThrow("Bots cannot drive Atomic Live");
    expect(activeAtomicLive()).toBeNull();
  });
  it("handles shield events by interrupting the bot and updating HUD status, and formats instant receipt latency", async () => {
    const h = harness({
      "/api/atomic-live/utterance": { kind: "instant", label: "Scrolled down", durationMs: 14, point: null, snapshot: snap({ instantCount: 1 }) },
      "/api/atomic-live/shield": snap({ state: "paused", pausedBy: "shield", shielded: { kind: "incognito", reason: "Incognito protected" } }),
    });
    const driver = createAtomicLiveDriver(h.deps);
    await driver.start();
    await driver.handle({ type: "utterance", text: "scroll down" });
    expect(driver.view().detail).toBe("Scrolled down · 14 ms");
    await driver.handle({ type: "shield", blocked: true, kind: "incognito", reason: "Incognito protected" });
    expect(h.requests.at(-1)).toEqual(["/api/atomic-live/shield", { blocked: true, kind: "incognito", reason: "Incognito protected" }]);
    expect(driver.view()).toMatchObject({ state: "paused", detail: "Incognito protected" });
  });

});
