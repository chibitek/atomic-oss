import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BUILD_LOOP_RULES, DEFINITION_OF_DONE, FIRST_HOUR_CHECKS, GO_NO_GO_CHECKLIST, REVIEW_AXES } from "./checklists.ts";
import {
  DOCUMENT_KINDS,
  TEMPLATE_DIR,
  TEMPLATES,
  decisionOf,
  detectKind,
  reviewFindings,
  validateGoNoGo,
  validatePlan,
  validateReview,
  validateSpec,
  type Validation,
} from "./documents.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const template = (kind: keyof typeof TEMPLATES) => read(join(TEMPLATE_DIR, TEMPLATES[kind]));
const messages = (result: Validation) => result.problems.map((problem) => problem.message);

const SPEC = `# Spec: parser

## Objective
Parse the config file.

## Tech stack
Node 24, TypeScript.

## Commands
pnpm test

## Project structure
server/config.ts

## Code style
House style.

## Testing strategy
Unit tests beside the code.

## Boundaries
- **Always:** run the suite.
- **Ask first:** new dependencies.
- **Never:** commit secrets.

## Success criteria
The suite passes.

## Open questions
None.
`;

const PLAN = `# Plan

## Goal
Ship the parser.

## Source spec
docs/spec.md

## Dependency graph
Task 2 needs task 1.

## Tasks

### Task 1: types
- Acceptance: types compile.
- Verify: pnpm typecheck

### Task 2: parser
- Acceptance: parses the sample.
- Verify: pnpm test server/config.test.ts

## Checkpoints
After task 2.

## Risks
Low.
`;

const review = (findings: string, verdict: string) => `# Review

## Summary
Parser change.

## Correctness
No findings.

## Readability
No findings.

## Architecture
No findings.

## Security
No findings.

## Performance
No findings.

## Findings
${findings}

## Verdict
${verdict}
`;

const ship = ({ boxes = "x", findings = "None.", rollback = "- Trigger: new error type in logs\n- Steps: revert the merge and redeploy the previous release", decision = "GO, Erick, 2026-10-07" } = {}) => `# GO/NO-GO

## Change summary
Parser ships to the internal ring.

## Review findings
${findings}

## Checklist
${GO_NO_GO_CHECKLIST.map((item) => `- [${boxes}] ${item}`).join("\n")}
${rollback === "" ? "" : `\n## Rollback plan\n${rollback}\n`}
## First-hour checks
${FIRST_HOUR_CHECKS.map((item) => `- [ ] ${item}`).join("\n")}

## Decision
${decision}
`;

describe("templates", () => {
  it.each(DOCUMENT_KINDS)("the %s template has every required section", (kind) => {
    const markdown = template(kind);
    expect(detectKind(markdown)).toBe(kind);
    const validators = { spec: validateSpec, plan: validatePlan, review: validateReview, ship: validateGoNoGo };
    expect(messages(validators[kind](markdown, { template: true }))).toEqual([]);
    expect(validators[kind](markdown).ok).toBe(false);
  });

  it("carry the same lists as the code", () => {
    const goNoGo = template("ship");
    for (const item of [...GO_NO_GO_CHECKLIST, ...FIRST_HOUR_CHECKS]) expect(goNoGo).toContain(`- [ ] ${item}`);
    const reviewTemplate = template("review");
    for (const axis of REVIEW_AXES) {
      expect(reviewTemplate).toContain(`## ${axis.title}`);
      expect(reviewTemplate).toContain(axis.question);
    }
    const guide = read("docs/chibitek/spec-to-ship.md");
    for (const item of [...BUILD_LOOP_RULES, ...DEFINITION_OF_DONE, ...FIRST_HOUR_CHECKS]) expect(guide).toContain(item);
  });
});

describe("spec", () => {
  it("passes when every section is filled in", () => {
    expect(messages(validateSpec(SPEC))).toEqual([]);
  });

  it("names a missing or empty section", () => {
    expect(messages(validateSpec(SPEC.replace(/## Commands\npnpm test\n/, "")))).toEqual(['missing section "Commands"']);
    expect(messages(validateSpec(SPEC.replace("Parse the config file.", "<fill in: objective>")))).toEqual(['section "Objective" is empty']);
  });

  it("requires Always, Ask first and Never under Boundaries", () => {
    expect(messages(validateSpec(SPEC.replace("- **Never:** commit secrets.\n", "")))).toEqual(['Boundaries is missing "Never"']);
  });

  it("ignores headings inside code fences", () => {
    const fenced = SPEC.replace(/## Open questions\nNone.\n/, "```md\n## Open questions\n```\n");
    expect(messages(validateSpec(fenced))).toContain('missing section "Open questions"');
  });
});

describe("plan", () => {
  it("passes when every task has acceptance criteria and a verification step", () => {
    expect(messages(validatePlan(PLAN))).toEqual([]);
  });

  it("fails a task with no verification step or an empty one", () => {
    expect(messages(validatePlan(PLAN.replace("- Verify: pnpm typecheck\n", "")))).toEqual(['task "Task 1: types" is missing its verification step (Verify: ...)']);
    expect(messages(validatePlan(PLAN.replace("- Acceptance: types compile.", "- Acceptance: TBD")))).toEqual(['task "Task 1: types" has its acceptance criteria left empty']);
  });

  it("needs at least one task", () => {
    const none = PLAN.replace(/### Task 1[\s\S]*?(?=## Checkpoints)/, "Write tasks here.\n\n");
    expect(messages(validatePlan(none))).toEqual(["Tasks needs at least one task as a subheading (### Task 1: ...)"]);
  });
});

describe("review", () => {
  it("approves with only minor findings", () => {
    expect(messages(validateReview(review("- Nit: rename x.\n- FYI: fine.", "APPROVE")))).toEqual([]);
  });

  it("refuses APPROVE with an open Required or Critical finding", () => {
    expect(messages(validateReview(review("- Required: handle the empty file.", "APPROVE")))).toEqual([
      "Verdict is APPROVE with 1 open Critical or Required finding(s)",
    ]);
    expect(validateReview(review("- ~~Required: handle the empty file.~~", "APPROVE")).ok).toBe(true);
    expect(validateReview(review("- Critical: injection (resolved)", "APPROVE")).ok).toBe(true);
    expect(validateReview(review("- Critical: injection.", "REQUEST CHANGES")).ok).toBe(true);
  });

  it("needs exactly one verdict", () => {
    expect(messages(validateReview(review("None.", "APPROVE or REQUEST CHANGES")))).toEqual(["Verdict must say exactly one of APPROVE or REQUEST CHANGES"]);
  });

  it("reads severity labels in any common form", () => {
    expect(reviewFindings("- **Critical:** a\n- [Nit] b\n- fyi: c\n- plain line").map((finding) => finding.severity)).toEqual(["Critical", "Nit", "FYI"]);
  });
});

describe("GO/NO-GO", () => {
  it("passes a complete GO record", () => {
    expect(messages(validateGoNoGo(ship()))).toEqual([]);
  });

  it("always needs a rollback plan", () => {
    expect(messages(validateGoNoGo(ship({ rollback: "" })))).toEqual(['missing section "Rollback plan"']);
    expect(messages(validateGoNoGo(ship({ decision: "NO-GO", rollback: "" })))).toEqual(['missing section "Rollback plan"']);
    expect(messages(validateGoNoGo(ship({ rollback: "- Trigger:\n- Steps: N/A" })))).toEqual(["Rollback plan is empty; a GO/NO-GO record always needs one"]);
    expect(messages(validateGoNoGo(ship({ rollback: "- Trigger: errors\n- Steps: watch it closely" })))).toEqual([
      "Rollback plan does not say how to undo the change (revert, roll back, disable a flag, redeploy or restore)",
    ]);
    expect(messages(validateGoNoGo(ship({ rollback: "Revert the merge." })))).toEqual(['Rollback plan is missing "Trigger:"', 'Rollback plan is missing "Steps:"']);
  });

  it("refuses GO with unticked boxes, and allows NO-GO with them", () => {
    expect(messages(validateGoNoGo(ship({ boxes: " " })))[0]).toMatch(/^GO with 9 unticked checklist item\(s\)/);
    expect(validateGoNoGo(ship({ boxes: " ", decision: "NO-GO" })).ok).toBe(true);
  });

  it("turns any open Critical into NO-GO", () => {
    expect(messages(validateGoNoGo(ship({ findings: "- Critical: token in logs." })))).toEqual([
      "Decision is GO with 1 open Critical finding(s); any Critical means NO-GO",
    ]);
    expect(validateGoNoGo(ship({ findings: "- Critical: token in logs.", decision: "NO-GO" })).ok).toBe(true);
  });

  it("reads exactly one decision", () => {
    expect(decisionOf("GO")).toBe("GO");
    expect(decisionOf("NO-GO, waiting on review")).toBe("NO-GO");
    expect(decisionOf("GO or NO-GO")).toBeNull();
    expect(decisionOf("<fill in: GO or NO-GO>")).toBeNull();
  });
});

describe("detectKind", () => {
  it.each([
    ["<!-- spec-to-ship: review -->\n# x", "", "review"],
    ["# x", "docs/go-no-go-parser.md", "ship"],
    ["# x", "plans/plan-1.md", "plan"],
    ["# x", "notes.md", null],
  ])("%j at %j is %s", (markdown, path, kind) => {
    expect(detectKind(markdown, path)).toBe(kind);
  });
});
