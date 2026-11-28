// The fixed lists of the Spec to Ship path, as data. The templates in
// docs/chibitek/spec-to-ship/ carry the same items, and a test keeps the two
// in step.
//
// Adapted in Chibitek's own words from agent-skills by Addy Osmani (MIT
// License); see NOTICE.

/** Rules for the Build step. */
export const BUILD_LOOP_RULES: readonly string[] = [
  "Work one task at a time, in plan order.",
  "Write the failing test first, then the code that makes it pass.",
  "After each task, run the full test suite and the build, not only the new test.",
  "Make one commit per task, with a message that names the task.",
  "Stage only the files you touched. Never use git add -A, git add . or git commit -a.",
  "If a task grows past its plan, stop and update the plan before going on.",
  "Stop for a separate, explicit approval before anything in the always-stop list.",
];

/** The five review axes, in the order a review covers them. */
export const REVIEW_AXES: readonly { title: string; question: string }[] = [
  { title: "Correctness", question: "Does it do what the spec says, including edge cases and failure paths? Do the tests prove it?" },
  { title: "Readability", question: "Can the next person follow it without the author in the room? Are names, structure and comments clear?" },
  { title: "Architecture", question: "Does it fit the existing design, keep boundaries clean and avoid new dependencies it does not need?" },
  { title: "Security", question: "Are input, auth, secrets, data access and logging handled safely?" },
  { title: "Performance", question: "Does it add slow paths, unbounded work or extra calls on a hot path?" },
];

/** Review finding labels, most severe first. Critical blocks the ship;
 * Required blocks approval until fixed. */
export const SEVERITIES: readonly string[] = ["Critical", "Required", "Nit", "Optional", "FYI"];

/** Every box ticked before a GO. */
export const GO_NO_GO_CHECKLIST: readonly string[] = [
  "Spec and plan were approved, and the build matches them",
  "Typecheck, lint and the full test suite pass on the commit that ships",
  "Five-axis review is done with no open Critical or Required findings",
  "Security review covered any auth, data, payment or config change",
  "No secrets in the diff, the logs or the PR body",
  "Migrations can be reversed, or have a tested restore path",
  "Risky changes ship behind a flag or a staged rollout",
  "Rollback plan is written below and its steps were dry run",
  "An owner is watching for the first hour after ship",
];

/** Checks in the first hour after a ship reaches production. */
export const FIRST_HOUR_CHECKS: readonly string[] = [
  "Health endpoint returns 200",
  "No new error types in logs or error tracking",
  "No latency regression against the last release (p95)",
  "Critical user flow tested by hand on the live build",
  "Logs and metrics are flowing",
  "Rollback path confirmed with a dry run",
];

/** Done means all of these, every time. */
export const DEFINITION_OF_DONE: readonly string[] = [
  "Meets every success criterion in the spec",
  "Tests cover the new behavior and the full suite passes",
  "Typecheck and lint pass",
  "Copy gate passes on any public or client copy the change touched",
  "Docs are updated where behavior or setup changed",
  "Reviewed on all five axes with no open Critical or Required findings",
  "Shipped through the normal release path, not only running on localhost",
  "First-hour production checks are done and recorded",
];
