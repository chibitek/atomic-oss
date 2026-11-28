import { describe, expect, it } from "vitest";

import { dictationText } from "../src/composer";
import { atomicAppFrom, SpeechLines, speechErrorText, speechHelperCandidates } from "../src/speech-model";

describe("speech helper location", () => {
  it("finds Atomic.app from the editor's MCP entry", () => {
    const command = "/Users/me/Applications/Atomic.app/Contents/Frameworks/Atomic Helper.app/Contents/MacOS/Atomic Helper";
    expect(atomicAppFrom([command, "/Users/me/Applications/Atomic.app/Contents/Resources/server/mcp-server.js"])).toBe("/Users/me/Applications/Atomic.app");
    expect(atomicAppFrom(["node", "/Users/me/Applications/Atomic.app/Contents/Resources/server/mcp-server.js"])).toBe("/Users/me/Applications/Atomic.app");
    expect(atomicAppFrom(["node", "/repo/scripts/mcp-server.ts"])).toBeUndefined();
  });

  it("tries the connected install first, then the usual places, once each", () => {
    expect(speechHelperCandidates(["/Applications/Atomic.app/Contents/MacOS/Atomic"], "/Users/me")).toEqual([
      "/Applications/Atomic.app/Contents/Resources/Atomic Speech.app",
      "/Users/me/Applications/Atomic.app/Contents/Resources/Atomic Speech.app",
    ]);
  });
});

describe("speech helper output", () => {
  it("reads partial and final transcripts across chunk boundaries", () => {
    const lines = new SpeechLines();
    expect(lines.push('{"partial":true,"text":"hel')).toEqual([]);
    expect(lines.push('lo"}\nnoise\n{"partial":false,"text":"hello there"}\n')).toEqual([
      { kind: "transcript", transcript: { text: "hello", final: false } },
      { kind: "transcript", transcript: { text: "hello there", final: true } },
    ]);
  });

  it("reads errors and explains them", () => {
    expect(new SpeechLines().push('{"error":"speech-not-authorized"}\n')).toEqual([{ kind: "error", reason: "speech-not-authorized" }]);
    expect(speechErrorText("speech-not-authorized")).toContain("Speech Recognition");
    expect(speechErrorText("mic-not-authorized")).toContain("Microphone");
    expect(speechErrorText("no-speech")).toContain("didn't hear anything");
    expect(speechErrorText("mic-failed")).toContain("Microphone");
    expect(speechErrorText("weird")).toBe("Dictation failed (weird).");
  });
});

describe("dictation into the composer", () => {
  it("appends speech after what was already typed", () => {
    expect(dictationText("", " hello ")).toBe("hello");
    expect(dictationText("Fix this", "in the parser")).toBe("Fix this in the parser");
    expect(dictationText("Line one\n", "line two")).toBe("Line one\nline two");
    expect(dictationText("Typed", "")).toBe("Typed");
  });
});
