import { describe, expect, it } from "vitest";

import { checkCopy, markUnsourcedClaims, NEEDS_NUMBER, type RuleId } from "./checker.ts";

const EM_DASH = "\u2014";
const rules = (text: string): RuleId[] => checkCopy(text).findings.map((finding) => finding.rule);

describe("anti-slop checker", () => {
  it("passes plain, specific copy", () => {
    const report = checkCopy("# Setup\n\nInstall Node 24 and pnpm. Then run the server and open the app.\n");
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("flags every em dash, even in code and quoted passages", () => {
    const text = `One${EM_DASH}two.\n\n\`a${EM_DASH}b\`\n\n<!-- copy-gate: off -->\nx${EM_DASH}y\n<!-- copy-gate: on -->\n\nAlso &mdash; here.`;
    const found = checkCopy(text).findings.filter((finding) => finding.rule === "em-dash");
    expect(found).toHaveLength(4);
    expect(found.every((finding) => finding.severity === "error")).toBe(true);
  });

  it("flags banned vocabulary with its inflections and reports the position", () => {
    const report = checkCopy("Intro line.\nWe are leveraging data and delved into it seamlessly.");
    const words = report.findings.filter((finding) => finding.rule === "vocabulary");
    expect(words.map((finding) => finding.match)).toEqual(["leveraging", "delved", "seamlessly"]);
    expect(words[0]).toMatchObject({ line: 2, column: 8, severity: "error" });
  });

  it("matches exact phrases only in their marketing form", () => {
    expect(rules("Embark on a journey in today's fast-paced world.")).toEqual(["phrase", "phrase", "phrase", "phrase"]);
    expect(rules("We curate the list.")).toEqual([]);
  });

  it("ignores code, links, comments and HTML attributes", () => {
    const text = [
      "Call `leverage()` from the shell.",
      "```ts\nconst robust = seamless();\n```",
      "Read [the guide](https://example.com/robust-seamless).",
      "<!-- delve -->",
      '<td width="50%" class="robust">Plain cell.</td>',
    ].join("\n\n");
    expect(checkCopy(text).findings).toEqual([]);
  });

  it.each([
    ["It's not just a tool, it's a platform.", "the \"not just X, it's Y\" construction"],
    ["This is not only fast but cheap.", "the \"not just X, but Y\" construction"],
    ["Whether you're a nurse or a doctor, it works.", "the \"whether you're X or Y\" opener"],
    ["That's where Atomic comes in.", "\"that's where X comes in\""],
    ["Imagine a world with no tickets.", "the \"imagine a...\" opener"],
    ["In conclusion, it works.", "essay-summary phrasing"],
    ["The result? Fewer tickets.", "self-answering question (\"The result?\")"],
    ["Here's the thing about logs.", "throat-clearing opener"],
    ["Ready to get started with the app?", "boilerplate call to action"],
  ])("flags the construction in %j", (text, message) => {
    const found = checkCopy(text).findings.filter((finding) => finding.rule === "construction");
    expect(found.map((finding) => finding.message)).toContain(message);
  });

  it("reads curly apostrophes like straight ones", () => {
    expect(rules("It\u2019s not just a tool, it\u2019s a habit.")).toContain("construction");
  });

  it("flags rule-of-three adjective padding and staccato beats, not plain lists", () => {
    expect(rules("Our app is faster, smarter, and better.")).toEqual(["rule-of-three"]);
    expect(rules("Plan. Build. Ship.")).toEqual(["rule-of-three"]);
    expect(rules("Run typecheck, lint, and tests before you push.")).toEqual([]);
    expect(checkCopy("It is simple, fast and secure.").findings[0].severity).toBe("warn");
  });

  it("flags punctuation cadence", () => {
    expect(rules("Logs rotate daily; old ones compress; the rest stay.")).toEqual(["cadence-semicolons"]);
    expect(rules("Our cloud-native, AI-powered, context-aware, enterprise-grade platform runs.")).toEqual(["cadence-hyphen-stack"]);
    expect(rules("It works! It ships!")).toEqual(["cadence-exclamation"]);
    expect(rules("It works -- mostly.")).toEqual(["cadence-dash"]);
  });

  it("flags stacked hedges as a warning", () => {
    const report = checkCopy("This might possibly fix the crash.");
    expect(report.findings.map((finding) => [finding.rule, finding.severity])).toEqual([["stacked-hedges", "warn"]]);
    expect(report.ok).toBe(true);
  });

  it("flags number claims with no source and accepts sourced ones", () => {
    expect(rules("Trusted by 10,000 customers.")).toEqual(["invented-proof"]);
    expect(rules("Builds are 3x faster now.")).toEqual(["invented-proof"]);
    expect(rules("Pages load 40% faster.")).toEqual(["invented-proof"]);
    expect(rules("Used by 120 teams ([report](https://example.com/report)).")).toEqual([]);
    expect(rules("Used by 120 teams, according to the 2026 audit.")).toEqual([]);
    expect(rules("The suite has 4 shards and 24 skills.")).toEqual([]);
    expect(checkCopy("Trusted by 10,000 customers.", { allowProof: true }).findings[0].severity).toBe("warn");
  });

  it("inserts [needs number] after unsourced claims, once", () => {
    const draft = "Trusted by 10,000 customers. Builds are 3x faster.\n\nSee `5 users` in code.";
    const first = markUnsourcedClaims(draft);
    expect(first.marked).toBe(2);
    expect(first.text).toBe(`Trusted by 10,000 customers ${NEEDS_NUMBER}. Builds are 3x faster ${NEEDS_NUMBER}.\n\nSee \`5 users\` in code.`);
    expect(markUnsourcedClaims(first.text)).toEqual({ text: first.text, marked: 0 });
    expect(rules(first.text)).toEqual(["needs-number", "needs-number"]);
  });

  it("counts errors and warnings and sets ok from errors only", () => {
    const report = checkCopy(`A robust tool. It is faster, smarter, and better.`);
    expect(report.errors).toBe(1);
    expect(report.warnings).toBe(1);
    expect(report.ok).toBe(false);
  });
});
