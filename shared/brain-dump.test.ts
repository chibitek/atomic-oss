import { describe, expect, it } from "vitest";

import { botKeywords, brainDumpToTasks, splitDumpIntoLines } from "./brain-dump.ts";

const ROSTER = [
  { id: "eng", name: "Engineering", keywords: ["repo", "pr", "merge", "build", "deploy"] },
  { id: "ea", name: "Executive Assistant", keywords: ["calendar", "schedule", "travel", "meeting"] },
  { id: "li", name: "LinkedIn Desk", keywords: ["linkedin", "post", "caption"] },
];

describe("splitDumpIntoLines", () => {
  it("splits bullets and strips markers", () => {
    expect(splitDumpIntoLines("- call Bill\n* ship the PR\n1. book flight")).toEqual([
      "call Bill",
      "ship the PR",
      "book flight",
    ]);
  });

  it("splits plain newlines with no bullets", () => {
    expect(splitDumpIntoLines("call Bill\nship the PR")).toEqual(["call Bill", "ship the PR"]);
  });

  it("keeps a short single line intact", () => {
    expect(splitDumpIntoLines("call Bill about the invoice")).toEqual(["call Bill about the invoice"]);
  });

  it("falls back to sentence splitting for one long unbroken line", () => {
    const long = "Merge the Forge PR today and make sure the staging deploy is green before announcing it in the team channel. Then book the flight to Miami for the client visit next week and confirm the hotel reservation with the front desk.";
    expect(splitDumpIntoLines(long)).toEqual([
      "Merge the Forge PR today and make sure the staging deploy is green before announcing it in the team channel.",
      "Then book the flight to Miami for the client visit next week and confirm the hotel reservation with the front desk.",
    ]);
  });

  it("returns empty for blank input", () => {
    expect(splitDumpIntoLines("   \n\n  ")).toEqual([]);
  });
});

describe("brainDumpToTasks", () => {
  it("routes each line to the bot whose keywords hit most", () => {
    const tasks = brainDumpToTasks("- merge the repo PR\n- book travel for the client meeting\n- draft a LinkedIn post", ROSTER);
    expect(tasks).toEqual([
      { text: "merge the repo PR", botId: "eng", botName: "Engineering", score: 3 },
      { text: "book travel for the client meeting", botId: "ea", botName: "Executive Assistant", score: 2 },
      { text: "draft a LinkedIn post", botId: "li", botName: "LinkedIn Desk", score: 2 },
    ]);
  });

  it("leaves a task unrouted when no bot's keywords match", () => {
    const [task] = brainDumpToTasks("water the plants", ROSTER);
    expect(task).toEqual({ text: "water the plants", botId: null, botName: null, score: 0 });
  });
});

describe("botKeywords", () => {
  it("reads routing words from the roster text and drops filler", () => {
    const keywords = botKeywords({ name: "Hiring", title: "General assistant", description: "Screens resumes and schedules interviews." });
    expect(keywords).toEqual(["hiring", "screens", "resumes", "schedules", "interviews"]);
  });

  it("routes a live-shaped roster with derived keywords", () => {
    const roster = [
      { id: "hire", name: "Hiring", title: "General assistant", description: "Screens resumes and schedules interviews." },
      { id: "li", name: "LinkedIn Desk", title: "General assistant", description: "Drafts LinkedIn posts." },
    ].map((bot) => ({ ...bot, keywords: botKeywords(bot) }));
    const [first, second] = brainDumpToTasks("- line up interviews for the tech role\n- draft a linkedin post", roster);
    expect(first.botId).toBe("hire");
    expect(second.botId).toBe("li");
  });
});
