import { describe, expect, it } from "vitest";

import { parsePastedTranscript, pastedTranscriptProvider } from "./pasted-transcript.ts";

describe("parsePastedTranscript", () => {
  it("reads YouTube's Show transcript copy, a time on its own line then the words", () => {
    expect(parsePastedTranscript("0:00\nWelcome back\n0:04\nToday we build\nan agent\n1:02:03\nthe end")).toEqual([
      { startMs: 0, endMs: 4_000, text: "Welcome back" },
      { startMs: 4_000, endMs: 3_723_000, text: "Today we build an agent" },
      { startMs: 3_723_000, endMs: 3_727_000, text: "the end" },
    ]);
  });

  it("reads times at the start of a line, bracketed or with a dash", () => {
    expect(parsePastedTranscript("[00:05] first\n0:10 - second")?.map((segment) => [segment.startMs, segment.text])).toEqual([[5_000, "first"], [10_000, "second"]]);
  });

  it("refuses text with no times", () => {
    expect(parsePastedTranscript("just words\nmore words")).toBeNull();
    expect(parsePastedTranscript("   ")).toBeNull();
  });
});

describe("pastedTranscriptProvider", () => {
  it("is available only with segments", async () => {
    expect(pastedTranscriptProvider(null).available({ videoId: "abcdefghijk" })).toBe(false);
    const provider = pastedTranscriptProvider([{ startMs: 0, endMs: 1, text: "hi" }]);
    expect(await provider.fetch({ videoId: "abcdefghijk" })).toEqual({ source: "pasted", segments: [{ startMs: 0, endMs: 1, text: "hi" }] });
  });
});
