import { describe, expect, it } from "vitest";

import { nexusRecord, parseSummary, summaryPrompt, type SummaryInput } from "./summary.ts";

const INPUT: SummaryInput = {
  videoId: "dQw4w9WgXcQ",
  comments: [
    { atMs: 65_000, text: "The setup shown is real." },
    { atMs: 151_000, text: "No benchmark backs this.", claim: { quote: "cuts token cost by 90 percent", verdict: "nonsense", reason: "No benchmark shown." } },
  ],
  detections: [{ kind: "github-repo", value: "acme/agent-kit", atMs: 65_000, from: "transcript" }],
  skipped: [[300_000, 420_000]],
};

const REPLY = [
  "## Features",
  "- Scaffolds an agent worker with one command",
  "* Runs on Postgres",
  "## Enable in our stack",
  "- Agent kit worker | Spark box | small",
  "- not a row",
  "## Notes",
  "The setup held up; the cost claim did not.",
].join("\n");

describe("summaryPrompt", () => {
  it("hands over the comments, claims and detections, never a transcript, and asks for the three sections", () => {
    const prompt = summaryPrompt(INPUT);
    expect(prompt).toContain("- 1:05 The setup shown is real.");
    expect(prompt).toContain('Claim: "cuts token cost by 90 percent" (nonsense: No benchmark shown.)');
    expect(prompt).toContain("- github-repo: acme/agent-kit (1:05)");
    for (const heading of ["## Features", "## Enable in our stack", "## Notes"]) expect(prompt).toContain(heading);
  });
});

describe("parseSummary", () => {
  it("reads the features, the enable plan rows and the notes, and adds the skipped stretches in code", () => {
    const summary = parseSummary(REPLY, INPUT.skipped)!;
    expect(summary.features).toEqual(["Scaffolds an agent worker with one command", "Runs on Postgres"]);
    expect(summary.enablePlan).toEqual([{ item: "Agent kit worker", where: "Spark box", effort: "small" }]);
    expect(summary.notes).toBe("The setup held up; the cost claim did not.");
    expect(summary.markdown).toContain("## Skipped\n- 5:00 to 7:00");
  });

  it("refuses a reply without the sections or without a feature", () => {
    expect(parseSummary("Great video!")).toBeNull();
    expect(parseSummary("## Features\n## Enable in our stack\n## Notes\nok")).toBeNull();
    expect(parseSummary("")).toBeNull();
  });
});

describe("nexusRecord", () => {
  it("keeps the summary, comments, claims and detections with times and the video link, and no transcript", () => {
    const summary = parseSummary(REPLY, INPUT.skipped)!;
    const record = nexusRecord({ ...INPUT, summary, endedAtMs: 600_000 });
    expect(record.title).toBe("Watch-Along: YouTube video dQw4w9WgXcQ");
    expect(record.content).toContain("# Watch-Along: https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(record.content).toContain("Watched to 10:00.");
    expect(record.content).toContain("## Comments\n- 1:05 The setup shown is real.");
    expect(record.content).toContain('## Claims\n- 2:31 "cuts token cost by 90 percent" (nonsense: No benchmark shown.)');
    expect(record.content).toContain("## Detected\n- github-repo: acme/agent-kit (1:05)");
    expect(record.result).toBe("2 features, 1 enable steps, 2 comments");
  });
});
