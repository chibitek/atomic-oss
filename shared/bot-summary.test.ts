import { describe, expect, it } from "vitest";

import { BOT_SUMMARY_MAX, botIntroSummary, fallbackBotSummary, sanitizeBotSummary } from "./bot-summary";

const persona = [
  "#### One job",
  "- Chibitek engineering specialist. Builds and reviews code.",
  "- Ships pull requests.",
  "#### Won't do",
  "- Push to main.",
].join("\n");

describe("sanitizeBotSummary", () => {
  it("turns markdown into plain prose", () => {
    expect(sanitizeBotSummary("## Summary\n**Builds** and _reviews_ code in [your repos](https://x.y). Ships `fixes` fast."))
      .toBe("Builds and reviews code in your repos. Ships fixes fast.");
  });

  it("keeps at most two sentences", () => {
    expect(sanitizeBotSummary("Writes code. Reviews pull requests. Deploys apps.")).toBe("Writes code. Reviews pull requests.");
  });

  it("caps the length", () => {
    const long = sanitizeBotSummary(`Helps with ${"many different things ".repeat(30)}every day.`);
    expect(long.length).toBeLessThanOrEqual(BOT_SUMMARY_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("drops a second sentence that would not fit", () => {
    const first = `Plans your week ${"and more ".repeat(15)}for you.`;
    expect(sanitizeBotSummary(`${first} ${"Also books travel ".repeat(10)}.`)).toBe(first);
  });

  it("removes labels, quotes and dashes", () => {
    expect(sanitizeBotSummary("Summary: \"Plans trips — books flights and hotels.\"")).toBe("Plans trips, books flights and hotels.");
  });

  it("returns nothing for empty or markup-only text", () => {
    expect(sanitizeBotSummary("")).toBe("");
    expect(sanitizeBotSummary("### \n---\n```\ncode\n```")).toBe("");
  });

  it("leaves words like C# alone", () => {
    expect(sanitizeBotSummary("Writes C# services.")).toBe("Writes C# services.");
  });
});

describe("fallbackBotSummary", () => {
  it("uses the first sentence of the description without headings", () => {
    expect(fallbackBotSummary({ description: persona })).toBe("Chibitek engineering specialist.");
  });

  it("falls back to the title", () => {
    expect(fallbackBotSummary({ description: "#### Only a heading", title: "Travel planner" })).toBe("Travel planner");
    expect(fallbackBotSummary({ description: "" })).toBe("");
  });
});

describe("botIntroSummary", () => {
  it("prefers the saved summary", () => {
    expect(botIntroSummary({ summary: "Writes and reviews code for you.", description: persona })).toBe("Writes and reviews code for you.");
    expect(botIntroSummary({ summary: " ", description: persona })).toBe("Chibitek engineering specialist.");
  });
});
