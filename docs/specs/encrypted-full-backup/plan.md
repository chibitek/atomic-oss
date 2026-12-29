<!-- spec-to-ship: plan -->
# Plan: Encrypted full backup and restore in Settings

## Goal

Write the spec for the existing encrypted full backup and restore Settings flow, and close the remaining Settings gap: explain why Export or Replace is disabled. Do not re-implement the archive engine. Draft only, into `Dev_Erick`.

## Source spec

`docs/specs/encrypted-full-backup/spec.md`

## Dependency graph

1. Spec and plan (this directory).
2. Settings help copy and tests, ported from [PR 565](https://github.com/chibitek/atomic/pull/565) onto current Settings, plus restore confirmation help.
3. Isolated Settings-flow screenshot.
4. Draft pull request into `Dev_Erick`.

No engine, HTTP, or format changes depend on these tasks.

## Tasks

### Task 1: Add the spec and this plan under `docs/specs/encrypted-full-backup/`.
  - Acceptance: `pnpm spec:check` accepts both files. The spec states what is included, how encryption works, the restore and validation flow, failure cases, and tests, matching the current code.
  - Verify: `pnpm spec:check docs/specs/encrypted-full-backup/spec.md` and `pnpm spec:check docs/specs/encrypted-full-backup/plan.md`

### Task 2: Show unmet export and restore conditions in Settings, with tests written first.
  - Acceptance: Export explains empty, short, long, unconfirmed, and mismatched passwords, busy or unknown status, and a pending restore. Restore explains a missing or inexact REPLACE. Passwords never appear in the new copy. Existing encryption defaults and guards stay the same.
  - Verify: `pnpm exec vitest run src/components/WorkspaceBackupSettings.test.ts`

### Task 3: Capture a Settings backup-flow screenshot from an isolated preview of the real component, and open a draft PR into `Dev_Erick`.
  - Acceptance: The PR body includes the screenshot, names the spec, and states that nothing is merged or deployed.
  - Verify: Screenshot file exists under `/workspace` and is linked in the PR body.

## Checkpoints

- After Task 1: the spec can be reviewed without any behavior change.
- After Task 2: focused Settings tests pass.
- After Task 3: draft PR is up, still unmerged.

## Risks

- PR 565 is still open and may overlap this UI help. This plan ports the idea onto current Settings (secrets, saved backups, selective restore) rather than merging 565 blindly.
- A full `pnpm test` and an Electron UI e2e run may be too heavy for the box disk and time budget. The PR must say so if they are not run, and must still include the focused tests and a screenshot.
- Archive encryption is easy to get wrong. This plan does not change it.
