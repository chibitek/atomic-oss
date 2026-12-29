// Regression for the Atomic Live "mic is off, paused, muted" bug: the Skydive ->
// Atomic Live rename tagged sessions "atomicLive", and speechOwner() dropped any
// tag with a capital letter, so every transcript and end event lost its owner.
// Atomic Live then dropped the words and read the first helper exit as another
// voice feature taking the mic, muting itself ("Mic is off").
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));

import { speechOwner } from "./speech.mjs";
import { ATOMIC_LIVE_ENDPOINT_MS, ATOMIC_LIVE_SPEECH_OWNER, createAtomicLiveVoice } from "../src/lib/atomic-live-voice";

describe("speechOwner", () => {
  it("echoes Atomic Live's owner tag unchanged", () => {
    expect(ATOMIC_LIVE_SPEECH_OWNER).toBe("atomic-live");
    expect(speechOwner({ owner: ATOMIC_LIVE_SPEECH_OWNER })).toEqual({ owner: ATOMIC_LIVE_SPEECH_OWNER });
  });

  it("keeps mixed-case owner tags instead of silently stripping them", () => {
    expect(speechOwner({ owner: "atomicLive" })).toEqual({ owner: "atomicLive" });
    expect(speechOwner({ owner: "AtomicLive" })).toEqual({ owner: "AtomicLive" });
    expect(speechOwner({ owner: "skydive" })).toEqual({ owner: "skydive" });
  });

  it("still rejects tags that are not short letter-and-hyphen words", () => {
    expect(speechOwner(undefined)).toEqual({});
    expect(speechOwner({})).toEqual({});
    expect(speechOwner({ owner: 7 })).toEqual({});
    expect(speechOwner({ owner: "" })).toEqual({});
    expect(speechOwner({ owner: "-live" })).toEqual({});
    expect(speechOwner({ owner: "atomic live" })).toEqual({});
    expect(speechOwner({ owner: "atomic_live" })).toEqual({});
    expect(speechOwner({ owner: "a".repeat(25) })).toEqual({});
    expect(speechOwner({ owner: "a".repeat(24) })).toEqual({ owner: "a".repeat(24) });
  });
});

describe("Atomic Live voice through the main-process owner tag", () => {
  it("submits a spoken turn and stays unmuted when events pass through speechOwner()", () => {
    let clock = 10_000;
    const starts = [];
    const submitted = [];
    let onLine = null;
    let onEnd = null;
    const voice = createAtomicLiveVoice({
      speech: {
        // Like startSpeech(): the session's events carry whatever speechOwner() keeps.
        speechStart: async (options) => { starts.push({ ...options, echoed: speechOwner(options) }); },
        speechStop: async () => {},
        onSpeechTranscript: (cb) => { onLine = cb; return () => { onLine = null; }; },
        onSpeechEnd: (cb) => { onEnd = cb; return () => { onEnd = null; }; },
      },
      submit: (text) => submitted.push(text),
      onChange: () => {},
      now: () => clock,
      timers: { setTimeout: () => 1, clearTimeout: () => {} },
    });
    voice.start();
    expect(starts).toEqual([{ endpointMs: ATOMIC_LIVE_ENDPOINT_MS, owner: ATOMIC_LIVE_SPEECH_OWNER, echoed: { owner: ATOMIC_LIVE_SPEECH_OWNER } }]);
    const tag = starts[0].echoed;
    onLine({ text: "open up calendar", partial: true, ...tag });
    clock += 3_000;
    onEnd({ code: 0, reason: "completed", ...tag });
    expect(submitted).toEqual(["open up calendar"]);
    expect(voice.view().mic).toBe("listening");
  });
});
