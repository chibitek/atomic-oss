import { describe, expect, it } from "vitest";

import { buildBoardSnapshot, countSources, parseDecision, parseHotRules, parsePersona, seatInitials, seatMatches, splitList, verdictBand } from "./board";

const persona = `# Seat: Steve Jobs (advisor persona)
Tags: board, board:seat:steve-jobs
Pillar: Product focus and taste
Owns the question: Is this insanely focused and great, and what are we saying no to?
Fact feeds (ask the Chair): CIO (feasibility, cost), Product
`;

const hot = `# Steve Jobs seat: hot sheet

Built by Chibitek from 113 saved sources of his own words. Not Steve Jobs.

## The 8 rules he decides by

1. **Focus is saying no.** Cut good projects. (V03 0:05:42)
2. **Start from the customer experience and work backward to the technology.** "you've got to start" (V02)

## How this seat scores an option
1. **Not a rule.** ignored
`;

const decision = `# Board decision: x
## Question
Should Chibitek offer a free board?

## Weights (set before round 1)
| Seat | Weight | Why |
|---|---|---|
| Paul Graham | 3 | demand |
| Steve Jobs | 2 | focus |

## Round 3, ratification
| Seat | Vote | Final score |
|---|---|---|
| Graham | SUPPORT | 6 |
| Jobs | DISSENT: not great yet | 5 |
Tally: 1 support, 1 dissent.

## Score
Weighted = (6x3 + 5x2) / 5 = 28 / 5 = **5.60**. Spread 1.

## Verdict: RESHAPE
Conditions:
1. One.
2. Two.
Kill criteria: a; b; c.
`;

describe("board parsers", () => {
  it("reads persona headers and splits feeds outside parentheses", () => {
    expect(parsePersona(persona)).toEqual({
      name: "Steve Jobs",
      pillar: "Product focus and taste",
      question: "Is this insanely focused and great, and what are we saying no to?",
      feeds: ["CIO (feasibility, cost)", "Product"],
      skills: [],
    });
    expect(parsePersona(`${persona}Skills: board-seat, consult-mode\n`).skills).toEqual(["board-seat", "consult-mode"]);
    expect(splitList("")).toEqual([]);
  });

  it("reads only the numbered rules section of the hot sheet", () => {
    const rules = parseHotRules(hot);
    expect(rules.map((r) => r.title)).toEqual(["Focus is saying no.", "Start from the customer experience and work backward to the technology."]);
    expect(rules[0]!.detail).toBe("Cut good projects. (V03 0:05:42)");
  });

  it("counts unique source ids in list and table rows", () => {
    expect(countSources("- S001 | a\n- S002 | b\n- S001 | dup\n| J12 | c |\ntext S003\n")).toBe(3);
  });

  it("parses a Chair decision file", () => {
    const d = parseDecision("decisions/2026-10-13-client-board.md", decision);
    expect(d).toMatchObject({ date: "2026-10-13", slug: "client-board", question: "Should Chibitek offer a free board?", verdict: "RESHAPE", score: 5.6, conditions: 2, killCriteria: 3, erickDecision: "pending", tally: "1 support, 1 dissent." });
    expect(d.weights).toEqual([{ seat: "Paul Graham", weight: 3 }, { seat: "Steve Jobs", weight: 2 }]);
    expect(d.votes).toEqual([{ seat: "Graham", vote: "SUPPORT", score: 6 }, { seat: "Jobs", vote: "DISSENT", score: 5 }]);
  });

  it("builds a snapshot in roster order and reports missing core files", () => {
    const snap = buildBoardSnapshot({
      "seats/warren-buffett/persona.md": "# Seat: Warren Buffett (advisor persona)\nPillar: Money\n",
      "seats/steve-jobs/persona.md": persona,
      "seats/steve-jobs/_hot.md": hot,
      "seats/steve-jobs/sources.md": "- J01 | a\n",
      "seats/steve-jobs/voice.md": "",
      "decisions/2026-10-13-client-board.md": decision,
      "HOW-TO-CALL.md": "x",
    }, "2026-10-14T23:00:00.000Z");
    expect(snap.seats.map((s) => s.slug)).toEqual(["steve-jobs", "warren-buffett"]);
    expect(snap.seats[0]!.files).toEqual(["seats/steve-jobs/_hot.md", "seats/steve-jobs/persona.md", "seats/steve-jobs/voice.md", "seats/steve-jobs/sources.md"]);
    expect(snap.missing).toEqual(["seats/warren-buffett/_hot.md", "seats/warren-buffett/sources.md"]);
    expect(snap.decisions).toHaveLength(1);
  });

  it("maps bands and loose seat labels", () => {
    expect([7.5, 6.27, 4.5, 4.4].map(verdictBand)).toEqual(["GO", "GO WITH CONDITIONS", "RESHAPE", "DON'T"]);
    expect(seatMatches("Gary Vaynerchuk", "Gary V")).toBe(true);
    expect(seatMatches("Paul Graham", "")).toBe(false);
    expect(seatInitials("Warren Buffett")).toBe("WB");
  });
});
