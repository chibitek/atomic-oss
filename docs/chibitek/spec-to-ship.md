# Spec to Ship

How Engineering takes a change from a written spec to something live in
Atomic, with production checks after Ship. Status: house process for Atomic,
updated 2026-10-07. The gates below are code in this repo, not just advice.
Optional internal write-up in the PAW (Personal Artificial Workflows) workspace:
`developer/docs/agent-build-pipeline-spec-to-ship-2026-10-06.md`.

The path and its checklists are adapted, in our own words, from
[agent-skills](https://github.com/addyosmani/agent-skills) by Addy Osmani
(24 skills plus a router skill, MIT License). See [NOTICE](../../NOTICE).

## The path

1. **Spec**: what we are building, why, and what done looks like.
   Template: [`spec-to-ship/spec.md`](spec-to-ship/spec.md).
2. **Plan**: how we will build it, as small tasks with checks.
   Template: [`spec-to-ship/plan.md`](spec-to-ship/plan.md).
3. **Build**: implement on a branch from `Dev_Erick` (or the agreed base),
   following the build loop below.
4. **Test**: typecheck, lint, the full test suite, and any scripted checks
   that fit the change.
5. **Review**: five-axis review on the pull request.
   Template: [`spec-to-ship/review.md`](spec-to-ship/review.md).
6. **Simplify** (optional): cut dead paths and unused surface when Review
   says the change grew. Understand code before you remove it, change one
   thing at a time, and keep the tests green.
7. **Ship**: fill in the GO/NO-GO record, then merge and release through the
   usual Atomic rings (internal first, then promote).
   Template: [`spec-to-ship/go-no-go.md`](spec-to-ship/go-no-go.md).
8. **Production checks**: run the first-hour checks on the live build. Code
   running on localhost is not shipped.

## What the code checks

Run these from the repo root. Each exits non-zero when a check fails.

| Command | What it checks |
|---|---|
| `pnpm spec:check spec.md` | Spec has Objective, Tech stack, Commands, Project structure, Code style, Testing strategy, Boundaries (with Always, Ask first and Never), Success criteria and Open questions, all filled in |
| `pnpm spec:check plan.md` | Plan has Goal, Source spec, Dependency graph, Tasks, Checkpoints and Risks, and every task has an `Acceptance:` and a `Verify:` line |
| `pnpm spec:check review.md` | Review covers all five axes and has one verdict; APPROVE is refused while a Critical or Required finding is open |
| `pnpm spec:check go-no-go.md` | GO/NO-GO record has a rollback plan with a trigger and undo steps, a GO has every box ticked, and any open Critical finding blocks a GO |
| `pnpm spec:check --templates` | The blank templates still have every required section (`pnpm lint` and CI run this) |
| `pnpm spec:gate --plan "<reply>" --action "<step>"` | Whether the build loop may take the next step on its own (see the approval gate) |

The kind comes from the `<!-- spec-to-ship: plan -->` line at the top of each
template, or from the file name, or from `--kind`.

The code lives in `server/spec-to-ship/`: `documents.ts` (validators),
`approval-gate.ts`, `checklists.ts` (the lists on this page) and `cli.ts`.
A test keeps the templates and this page in step with the lists in code.

## Build loop rules

- Work one task at a time, in plan order.
- Write the failing test first, then the code that makes it pass.
- After each task, run the full test suite and the build, not only the new test.
- Make one commit per task, with a message that names the task.
- Stage only the files you touched. Never use git add -A, git add . or git commit -a.
- If a task grows past its plan, stop and update the plan before going on.
- Stop for a separate, explicit approval before anything in the always-stop list.

For a bug, first write a test that fails because of the bug, then fix it.

## Approval gate

One explicit approval of the plan lets the build loop run. "Yes", "approved",
"go ahead", "ship it" and "LGTM" count. A hedged reply does not: "sure,
maybe", "I think so", "looks reasonable" and "should be fine" all stop the
loop, and so does a bare "ok".

Always-stop list: auth, migrations, payments, deletes, deploys and secrets.
Each of these stops for its own explicit approval, even after the plan was
approved. `server/spec-to-ship/approval-gate.ts` holds the word lists, and
`pnpm spec:gate` runs them on a reply and a step description.

## Review rubric

Every review covers five axes, tests first:

- **Correctness**: does it do what the spec says, edge cases and failure
  paths included, and do the tests prove it?
- **Readability**: can the next person follow it without the author?
- **Architecture**: does it fit the existing design without new
  dependencies it does not need?
- **Security**: are input, auth, secrets, data access and logging safe?
- **Performance**: does it add slow paths or unbounded work?

Label each finding Critical, Required, Nit, Optional or FYI. Critical blocks
the ship. Required blocks approval until fixed.

## GO/NO-GO

Code, security and test review merge into one record and one decision. Any
open Critical finding means NO-GO. The rollback plan is mandatory: a record
without one fails `pnpm spec:check`, whether it says GO or NO-GO. A change of
two files or fewer, under 50 lines, that touches no auth, payments, data or
config may skip the full record with a reviewer's say-so.

## First-hour production checks

- Health endpoint returns 200
- No new error types in logs or error tracking
- No latency regression against the last release (p95)
- Critical user flow tested by hand on the live build
- Logs and metrics are flowing
- Rollback path confirmed with a dry run

If a check fails, follow the rollback plan first and investigate after.

## Definition of Done

- Meets every success criterion in the spec
- Tests cover the new behavior and the full suite passes
- Typecheck and lint pass
- Copy gate passes on any public or client copy the change touched
- Docs are updated where behavior or setup changed
- Reviewed on all five axes with no open Critical or Required findings
- Shipped through the normal release path, not only running on localhost
- First-hour production checks are done and recorded

## Code first

House rule (Erick, 2026-10-07): build with plain code first. A model is
called at runtime only when code cannot produce the same output, and the
PR says why in one line. Every gate on this page is code.

## Where it lives

- This file: Atomic-facing summary.
- Templates: [`docs/chibitek/spec-to-ship/`](spec-to-ship/).
- Code: `server/spec-to-ship/`.
- PAW (optional): `developer/docs/agent-build-pipeline-spec-to-ship-2026-10-06.md`
  for the fuller internal pipeline notes.
