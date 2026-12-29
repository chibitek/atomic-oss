<!-- spec-to-ship: spec -->
# Spec: Encrypted full backup and restore in Settings

## Objective

Give a user a complete, portable copy of one Atomic workspace from **Settings → Backups**, and a validated way to replace that workspace on this computer or another one. Encryption is on by default. The archive password is turned into the encryption key; the key is never stored. Keys, passwords, and tokens travel only inside an encrypted archive, and only when the user leaves **Include saved keys, passwords, and tokens** checked.

This is already the shipping behavior of full workspace backups (Settings export/import, `.ombbackup`, selective restore) as of 0.1.187, including later work after [PR 518](https://github.com/chibitek/atomic/pull/518) and [PR 576](https://github.com/chibitek/atomic/pull/576). This document is the written spec for that Settings flow. It also covers the remaining Settings gap called out in [PR 565](https://github.com/chibitek/atomic/pull/565): when Export or Replace stays disabled, the screen must say why, instead of failing silently. PR 565 is still an open draft against an older Settings snapshot; this work ports that help onto the current Settings UI.

## Tech stack

- TypeScript on Node, inside the existing Atomic server and the Settings renderer.
- Archive format in `server/workspace-backup-archive.ts`: passphrase to a 32-byte key through scrypt (`N = 131072`, `r = 8`, `p = 1`, `maxmem = 256 MiB`), then AES-256-GCM over a tar payload. A random 16-byte salt and 12-byte IV sit in the header, which is also used as GCM additional authenticated data. The auth tag (16 bytes) is appended. The password is 12 to 1024 characters (at most 1024 bytes). The key buffer is zeroed after decrypt.
- Unencrypted layout: magic `OMB-WORKSPACE-PLAIN-1\n`, tar, SHA-256 of everything before the digest. The checksum detects damage, not a malicious edit, which is why a plain backup never holds credentials. Encrypted magic is `OMB-WORKSPACE-1\n`.
- Existing modules: `server/workspace-backup.ts`, `server/workspace-backup-secrets.ts`, `server/workspace-backup-policy.ts`, `server/workspace-backup-http.ts`, `shared/workspace-backup.ts`, `src/components/WorkspaceBackupSettings.tsx`. Desktop secure-store entries travel through `electron/workspace-restore-secrets.mjs` over the private port, never in the renderer.
- No new dependencies and no runtime LLM calls. Copy lives in `src/locales/en.json`.

## Commands

- `pnpm spec:check docs/specs/encrypted-full-backup/spec.md` and `docs/specs/encrypted-full-backup/plan.md`
- `pnpm exec vitest run src/components/WorkspaceBackupSettings.test.ts`
- `pnpm exec vitest run server/workspace-backup.test.ts server/workspace-backup-policy.test.ts server/workspace-backup-http.test.ts server/workspace-backup-portable.test.ts server/workspace-backup-maintenance.test.ts server/workspace-backup-workflow.test.ts`
- `pnpm typecheck`
- `pnpm lint` (includes `pnpm copy:check --strict`, `pnpm spec:check --templates`, and ratchets)
- `pnpm i18n:check`
- Renderer recipe (optional, isolated fixture only): `OMB_UI_E2E=1 pnpm exec vitest run scripts/testing/workspace-backup-ui.e2e.test.ts`
- Manual: open Settings → Backups in an isolated fixture, not the user's live profile. Confirm the export help and a validated restore preview. Never generate a backup of a live workspace in this work.

## Project structure

- `docs/specs/encrypted-full-backup/spec.md`: this document.
- `docs/specs/encrypted-full-backup/plan.md`: tasks for the Settings help and the written spec.
- `src/components/WorkspaceBackupSettings.tsx`: Export full backup, Import backup, saved `~/atomic_backup` list, preview, part choices, REPLACE, last-restore receipt. Inline help for unmet export and restore conditions (PR 565, extended to restore).
- `src/components/WorkspaceBackupSettings.test.ts`: Settings guards, including the new help copy and accessibility references.
- `src/locales/en.json`: help strings. Other language packs stay partial and fall back to English.
- Existing engine, unchanged unless a test proves a bug: `server/workspace-backup-archive.ts`, `server/workspace-backup.ts`, `server/workspace-backup-secrets.ts`, `server/workspace-backup-policy.ts`, `server/workspace-backup-http.ts`, `shared/workspace-backup.ts`, `src/lib/workspace-backup-client.ts`.
- User-facing overview: `apps/docs/content/docs/self-hosting/data-and-backups.mdx`. Verification recipe: `docs/verification/workspace-backups.md`.

## Code style

House style from `CONTRIBUTING.md` and the 2026-10-07 code-first lock: plain functions, comments that say why, and no runtime model call for backup, restore, validation, or Settings help. Passwords never appear in help copy, logs, URLs, or storage. Validation uses the existing length and equality checks; do not weaken them.

## Testing strategy

- Settings unit tests, regression-first for the help copy: empty password, 11 characters, exactly 12 matching, more than 1024, missing confirmation, mismatch, encryption off, status unavailable, server busy, a local export or preview already running, pending restore (restart copy replaces the forms), and restore help when REPLACE is missing or not exact. Confirm `aria-describedby` points at the status text. Existing tests still cover export POST, no password in a URL or storage, upload, preview, exact REPLACE, expired stages, client-state recovery, encryption-off dropping secrets, and the last-restore receipt.
- Server and archive tests already prove authenticated encryption, a wrong or damaged file, path traversal, links and duplicate entries, SQLite online backup, changing files during export, selective restore, credential exclusion, destination credential preservation, and interrupted replacement recovery. This PR does not re-implement those; it must not break them.
- Synthetic fixtures only. Never read the user's profile, keychain, or a live backup.
- A screenshot of the Settings backup flow, taken from an isolated preview of the real Settings component (or the renderer fixture), is required before the PR is considered finished. Passing tests alone are not enough.

## What a full backup includes

Included, for this workspace only:

- Bots, rooms, conversations, and complete message records
- Attachments, custom avatars, instructions, memory, skills, and other durable workspace files
- Routines and run logs; scheduled routines and calendar calls come back paused
- Non-secret app settings (allowlisted portable `config.json` keys when secrets are not included)
- Drafts and preferences from the browser that performed the export (`clientState`)
- Project checkouts that cannot be re-cloned are copied; clean checkouts already pushed to origin are listed, not copied
- Managed desktop files under Local VM / managed desktop homes, minus excluded browser-profile paths
- Saved keys, passwords, tokens, provider sign-in folders, and the desktop secure-store bundle, only when the archive is encrypted and **Include saved keys, passwords, and tokens** is checked (the default)

Never included:

- This computer's Chibitek sign-in, phone pairing, the companion app, command-line tool sign-ins kept in the system keychain, and browser profiles
- An unencrypted archive never contains keys, passwords, or tokens
- Remote VM disks, other workspaces, external project directories, default CLI login homes such as `.claude` and `.codex` when they sit outside the data folder, downloaded tools, caches, known temporary sockets and leases, hook tokens, and live device sessions
- If a provider login home has been placed inside ordinary workspace files rather than `providers/`, export and restore refuse to proceed

Limits: 64 GB of workspace files and 100,000 entries. Exceeding either fails visibly. Concurrent backup operations stay serialized. Export can run while the workspace is in use (changing files may be included with a warning). Restore requires an idle workspace, writes a safety copy under `.backups/safety-<restore-id>/`, and needs a full desktop quit and reopen, or a hosted server restart. Staging and safety copies are not encrypted with the export password; they need ordinary host and disk protection.

## Restore flow and validation

1. Choose a `.ombbackup` file (or a saved workspace file under `~/atomic_backup`) and, if the file is encrypted, enter its password.
2. Validate authenticates the whole file before parsing (GCM tag, or the plain SHA-256 digest). A wrong password and a damaged file share one message: "The backup password is incorrect, or the backup file is damaged. Nothing was restored."
3. Preview shows date, app version, counts, warnings, exclusions, and whether secrets are inside.
4. The user chooses parts to restore: conversations, app settings, routines, saved credentials (only if the archive has them), and managed desktop files. Anything left unticked keeps this computer's current copy. Saved credentials require app settings, so connection definitions stay paired with their keys.
5. Type **REPLACE** exactly. The previous workspace is retained as the safety copy. This is replacement, not a merge.
6. Restart. The initiating browser may recover its own drafts; other browsers keep theirs. After restart, Settings reports whether secrets were applied, what to sign in to again, unresolved paths, and checkouts to clone.

## Failure cases

- Password too short, too long, missing, or confirmation does not match: export stays disabled and Settings explains the unmet condition. The export API also rejects an invalid password.
- Encryption off: export is allowed without a password; secrets are dropped; Settings warns that accounts must be reconnected after a restore.
- Backup or restore already running, or status not yet known: export and import stay disabled, with a reason.
- Pending restore: forms are replaced by restart instructions.
- Wrong password, damaged file, unsupported magic, or an oversized upload: validation fails, nothing is replaced.
- Path traversal, unsafe links, duplicate entries, or a modified staging tree: restore rejects the archive or the staged copy.
- Limits exceeded, a provider login home in ordinary files, or a non-admin caller: the request fails visibly.
- Interrupted replacement: the previous files are put back before the server loads them.
- Secrets install can fail after a successful file restore; Settings then tells the user to reconnect accounts. Destination credentials stay untouched when the archive has no secrets, or when credentials are left unticked.

## Boundaries

- **Always:** keep encryption defaults and password limits; never write secrets into an unencrypted archive; never show, log, or store the backup password; use an isolated fixture for any UI or archive test; run typecheck, lint, and the focused backup tests before each commit; leave iOS and stable promotion untouched.
- **Ask first:** changing scrypt or GCM parameters; adding a new class of secrets to the archive; raising the 64 GB or 100,000-entry limits; turning encryption off by default; any merge, deploy, or release.
- **Never:** recover or reset a forgotten backup password; back up or restore the user's live profile during this work; print secrets; credit or route this through a runtime model; touch Atomic iOS or release channels.

## Success criteria

- Settings → Backups still exports an encrypted `.ombbackup` with a 12-1024 character password and confirmation, and still validates a file before any replacement.
- When export or replace is disabled, a visible, accessible status line states the current unmet condition. Matching, in-range passwords enable export. Exact `REPLACE` with at least one chosen part enables replace.
- Unencrypted export cannot include secrets. Encrypted export with the secrets box checked is the only path that carries them.
- A wrong password or damaged file restores nothing.
- New Settings tests pass. Existing backup server and archive tests are not weakened. Typecheck and lint pass for the files this PR touches.
- The PR includes a screenshot of the Settings backup flow.

## Open questions

- Should PR 565 be closed as superseded once this draft lands on `Dev_Erick`, or kept until Erick compares the two? Decides: Erick. This PR ports the help onto current Settings rather than merging 565 as-is.
- Should a forgotten-password warning be stronger than the existing "it cannot be recovered" hint? Decides: Erick. This PR does not add a recovery path.
- Company and team backups stay on their own Settings cards. Folding them into this spec is out of scope unless Erick asks.
