<!-- spec-to-ship: plan -->
# Plan: Terminal as a release platform

## Goal

Ship `@chibitek/chibi` with every release at the app's version, add terminal commands for every app feature over the existing loopback API, and add a parity test that keeps them from drifting, as the spec describes.

## Source spec

[spec.md](spec.md)

## Dependency graph

- Task 1 (release step) and Task 2 (parity table and test) are independent.
- Tasks 3 to 6 (command groups) each need Task 2's table entry and are independent of each other.
- Task 7 (completion and docs) needs 3 to 6.
- Task 8 (shell end to end) needs 7.

## Tasks

### Task 1: publish with every release

- Files: `scripts/release-npm.mjs`, its test, the release docs
- Acceptance: builds the package, refuses when its version differs from `package.json`, publishes; the Mac release flow calls it after the feed check.
- Verify: `node scripts/release-npm.mjs --dry-run`

### Task 2: parity table and test

- Files: `shared/platform-parity.ts`, `server/platform-parity.test.ts`
- Acceptance: lists every feature route the companion apps call, each mapped to a terminal command or marked missing; the test fails on any missing entry once Tasks 3 to 6 land.
- Verify: `pnpm vitest run server/platform-parity.test.ts`

### Task 3: chat and bots

- Files: `server/cli-commands/chat.ts`, `server/cli-commands/bots.ts`, tests
- Acceptance: `chibi bots` lists bots; `chibi chat <bot> "message"` sends and streams the reply; `chibi chat <bot>` opens an interactive prompt.
- Verify: `pnpm vitest run server/cli-commands`

### Task 4: tasks and review

- Files: `server/cli-commands/tasks.ts`, `server/cli-commands/review.ts`, tests
- Acceptance: create and list tasks; list "Ready for you" results and mark them reviewed.
- Verify: `pnpm vitest run server/cli-commands`

### Task 5: models and launch

- Files: `server/cli-commands/models.ts`, `server/cli-commands/launch.ts`, tests
- Acceptance: `chibi models` matches the gateway's `/v1/models`; `chibi launch codex|claude|opencode|cline` writes or prints the same setup the Settings button does (shared with the model source spec, Task 8 there).
- Verify: `pnpm vitest run server/cli-commands`

### Task 6: remaining parity gaps

- Files: as the parity table shows
- Acceptance: the parity test passes with no missing entries.
- Verify: `pnpm vitest run server/platform-parity.test.ts`

### Task 7: completion and guide

- Files: `server/cli-commands/completion.ts`, `docs/chibitek/terminal.md`
- Acceptance: completion scripts for zsh, bash and PowerShell; the guide covers install and use on each.
- Verify: `pnpm copy:check`; load each completion script in its shell

### Task 8: shell end to end

- Files: PR test plan only
- Acceptance: one chat turn and one review in zsh, bash and PowerShell against a fixture server.
- Verify: recorded commands and output in the PR body

## Checkpoints

- After this spec and plan: Erick answers the registry question.
- Before the first public publish: Erick's yes.
- After Task 2: review the parity table before building commands.
- After Task 8: GO/NO-GO before merge.

## Risks

- Commands drift from the app: the parity test is the guard, using the same route list as the companion allowlist test.
- A publish with the wrong version: Task 1 refuses on mismatch.
- Shell differences (quoting, colors) in PowerShell: Task 8 covers each shell by hand.
