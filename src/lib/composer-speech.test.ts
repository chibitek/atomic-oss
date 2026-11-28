import { expect, it, vi } from "vitest";
import { dictationEndNotice, startComposerSpeechSession } from "./composer-speech";

it("preserves typed text, stops on Send, and ignores queued transcripts and errors afterward", () => {
  let transcript!: (line: { text?: string }) => void;
  let end!: (info: { code: number }) => void;
  const off = vi.fn();
  const bridge = {
    speechStart: vi.fn(async () => {}), speechStop: vi.fn(async () => {}),
    onSpeechTranscript: (callback: typeof transcript) => { transcript = callback; return off; },
    onSpeechEnd: (callback: typeof end) => { end = callback; return off; },
  };
  const text = vi.fn(); const error = vi.fn();
  const stop = startComposerSpeechSession(bridge, "Typed first.", text, error);
  transcript({ text: "Line one. Line two. Line three." });
  expect(text).toHaveBeenLastCalledWith("Typed first. Line one. Line two. Line three.");
  stop();
  transcript({ text: "Late recognition" });
  end({ code: 1 });
  expect(text).toHaveBeenCalledTimes(1);
  expect(error).not.toHaveBeenCalled();
  expect(bridge.speechStop).toHaveBeenCalledTimes(1);
  stop();
  expect(bridge.speechStop).toHaveBeenCalledTimes(1);
});

it("names the missing grant, and never blames permissions when nothing was said", () => {
  expect(dictationEndNotice(1, "speech-not-authorized")).toEqual({ key: "composer.dictation.permission", pane: "speech" });
  expect(dictationEndNotice(1, "mic-not-authorized")).toEqual({ key: "composer.dictation.permission", pane: "mic" });
  expect(dictationEndNotice(1, "helper-exited")).toEqual({ key: "composer.dictation.permission", pane: "mic" });
  expect(dictationEndNotice(1, "no-speech")).toEqual({ key: "composer.dictation.noSpeech", pane: null });
  expect(dictationEndNotice(2, "unsupported-platform")).toEqual({ key: "composer.dictation.macOnly", pane: null });
  expect(dictationEndNotice(0, "completed")).toBeNull();
});
