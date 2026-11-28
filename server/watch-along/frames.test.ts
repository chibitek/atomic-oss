import { describe, expect, it } from "vitest";

import { askPrompt, decodeFrame, FRAME_MAX_BYTES, readsFrames, recentTranscript } from "./frames.ts";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const dataUrl = (bytes: Buffer, mime = "image/jpeg") => `data:${mime};base64,${bytes.toString("base64")}`;

describe("decodeFrame", () => {
  it("takes a JPEG data URL from the player capture", () => {
    expect(decodeFrame(dataUrl(JPEG))).toEqual(JPEG);
  });

  it("refuses anything else", () => {
    expect(decodeFrame(dataUrl(Buffer.from("not a jpeg")))).toBeNull();
    expect(decodeFrame(dataUrl(JPEG, "image/png"))).toBeNull();
    expect(decodeFrame(dataUrl(Buffer.concat([JPEG, Buffer.alloc(FRAME_MAX_BYTES)])))).toBeNull();
    expect(decodeFrame(42)).toBeNull();
    expect(decodeFrame("data:image/jpeg;base64,@@@")).toBeNull();
  });
});

describe("readsFrames", () => {
  it("needs an engine that takes images and a model the registry flags", () => {
    const images = { capabilities: { images: true } };
    expect(readsFrames(images, "claude-opus-5-5")).toBe(true);
    expect(readsFrames(images, "claude-sonnet-5")).toBe(false);
    expect(readsFrames({ capabilities: { images: false } }, "claude-opus-5-5")).toBe(false);
    expect(readsFrames(undefined, "claude-opus-5-5")).toBe(false);
  });
});

describe("recentTranscript", () => {
  const segments = [
    { startMs: 0, endMs: 5_000, text: "long ago" },
    { startMs: 100_000, endMs: 105_000, text: "just before" },
    { startMs: 120_000, endMs: 125_000, text: "right now" },
    { startMs: 130_000, endMs: 135_000, text: "not yet" },
  ];

  it("keeps the last minute up to the paused second", () => {
    expect(recentTranscript(segments, 122_000)).toBe("just before right now");
  });
});

describe("askPrompt", () => {
  it("names the time, says whether a frame is attached, fences the transcript and ends with the question", () => {
    const prompt = askPrompt({ videoId: "abcdefghijk", atMs: 222_000, question: "What is that command?", transcript: "run npx agent-kit", frame: true });
    expect(prompt).toContain("paused YouTube video abcdefghijk at 3:42");
    expect(prompt).toContain("The attached image is the frame on screen now.");
    expect(prompt).toContain("<transcript>\nrun npx agent-kit\n</transcript>");
    expect(prompt.endsWith("Their question:\nWhat is that command?")).toBe(true);
    expect(askPrompt({ videoId: "abcdefghijk", atMs: 0, question: "q", transcript: "", frame: false }))
      .toContain("No frame of the screen is attached; answer from the transcript.");
  });
});
