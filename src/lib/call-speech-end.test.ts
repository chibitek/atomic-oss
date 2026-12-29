import { describe, expect, it } from "vitest";
import { callSpeechEnd, MAX_SILENT_RETRIES } from "./call-speech-end";

const base = { code: 1, listening: true, heard: "", failures: 0 };

describe("callSpeechEnd", () => {
  it("names a real permission failure", () => {
    const end = callSpeechEnd({ ...base, reason: "mic-not-authorized" });
    expect(end).toMatchObject({ kind: "note" });
    expect(end.kind === "note" && end.note).toMatch(/Microphone/);
  });

  it("names macOS Dictation being off instead of blaming the microphone", () => {
    const end = callSpeechEnd({ ...base, reason: "dictation-disabled" });
    expect(end.kind === "note" && end.note).toMatch(/Dictation/);
  });

  it("sends what was heard when the recognizer hiccups mid-turn", () => {
    expect(callSpeechEnd({ ...base, reason: "recognition-error", heard: " book the room " }))
      .toEqual({ kind: "send", text: "book the room" });
  });

  it("listens again after a silent stop instead of blaming permissions", () => {
    expect(callSpeechEnd({ ...base, reason: "no-speech" })).toEqual({ kind: "listen", failed: true });
    expect(callSpeechEnd({ ...base, reason: "helper-exited" })).toEqual({ kind: "listen", failed: true });
  });

  it("gives up with a plain note after repeated silent stops", () => {
    const end = callSpeechEnd({ ...base, reason: "no-speech", failures: MAX_SILENT_RETRIES });
    expect(end.kind === "note" && end.note).toMatch(/Try microphone again/);
  });

  it("starts the next turn after a normal end, and ignores ends outside listening", () => {
    expect(callSpeechEnd({ ...base, code: 0, reason: "completed" })).toEqual({ kind: "listen", failed: false });
    expect(callSpeechEnd({ ...base, reason: "no-speech", listening: false })).toEqual({ kind: "ignore" });
  });
});
