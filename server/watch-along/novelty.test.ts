import { describe, expect, it } from "vitest";

import { contentWords, nonSpeechShare, novelty } from "./novelty.ts";

const TALK = "Today we set up the agent kit with Postgres, wire the queue workers, and measure latency under real production load.";

describe("contentWords", () => {
  it("drops stopwords, filler and caption markers, and keeps tech words", () => {
    expect(contentWords("Um, so we [Music] deploy Node.js and C++ on k8s")).toEqual(["deploy", "node.js", "c++", "k8s"]);
  });
});

describe("nonSpeechShare", () => {
  it("counts markers against words", () => {
    expect(nonSpeechShare("[Music] [Music] ♪ hello")).toBe(0.75);
    expect(nonSpeechShare("")).toBe(1);
  });
});

describe("novelty", () => {
  it("calls a window with new words novel", () => {
    expect(novelty(TALK, [])).toMatchObject({ novel: true });
  });

  it("skips music or silence", () => {
    expect(novelty("[Music] [Music] [Applause] ♪ yeah", [])).toMatchObject({ novel: false, reason: "music-or-silence" });
  });

  it("skips a window with too few new words", () => {
    expect(novelty("So yeah, okay, right.", [])).toMatchObject({ novel: false, reason: "too-few-words" });
  });

  it("skips heavy overlap with the windows before (rolling auto-captions)", () => {
    const previous = [TALK];
    const repeat = `${TALK} Then latency again, with new graphs shown twice today here.`;
    expect(novelty(repeat, previous, { minNewWords: 3 })).toMatchObject({ novel: false, reason: "overlap" });
  });

  it("is forced novel by a new detection", () => {
    expect(novelty("So yeah, okay.", [], { force: true })).toMatchObject({ novel: true });
  });
});
