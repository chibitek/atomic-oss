<!-- spec-to-ship: spec -->
# Spec: 1Password agent access as a setup option

## Objective

Today, giving Atomic bots unattended secret access on a Mac is a manual,
per-machine ritual: create a 1Password service account, hand the token to a bot,
write `~/.config/atomic/service-account.env`, install a loader script, verify.
Proven on Erick's Mac on 2026-10-25 (service account `atomic-agent`, vault
"Shared with Grok Bot", keychain opened and verified end to end). New Atomic
installations should offer this as a first-class, optional setup step so any
user gets the same result without a bot walking them through it.

## Non-goals (hard limits)

- Atomic never creates the service account. That is a 1Password admin action by
  the user, once, in the 1Password app. The setup screen explains it and takes
  the token; it does not automate token creation.
- No multi-vault management, no token rotation UI, no biometrics bridging in
  this increment.
- The token is written to a 0600 file on disk, never logged, never echoed to a
  bot transcript, never sent to any server. Same rule as today's manual flow.
- Bots keep using `op` through the loader. Nothing here gives a bot a new
  direct credential store.

## Design

- New optional step in onboarding and a matching section in Settings:
  "1Password agent access". One explanatory paragraph (create the service
  account in 1Password: Developer, Service Accounts, read-only, scoped to the
  agent vault), one password-style field for the token, one "Verify" button.
- On save, the desktop host:
  1. Writes `~/.config/atomic/service-account.env` with mode 0600,
     `OP_SERVICE_ACCOUNT_TOKEN=<value>`. Rejects values not starting with `ops_`.
  2. Installs `~/.config/atomic/op-loader.sh` (ships as a bundled resource;
     sources the env file when present, otherwise falls back to desktop-app
     auth). Installed only if absent, never overwritten silently.
  3. Verifies: `op whoami` must report `User Type: SERVICE_ACCOUNT`. Failure
     shows the plain fix (recreate the service account, check vault scope).
- macOS only in this increment. On other platforms the step renders as
  unavailable with a one-line reason.
- State stored: a single boolean "configured" plus the verification result and
  timestamp. The token itself is read back only from the env file, never kept
  in app state.

## Tech stack

React onboarding/Settings UI (`src/`), Electron host side
(`electron/`) for file writes and the `op whoami` check. No new dependencies:
`fs`, `child_process`, the existing `op` CLI.

## Commands

- `pnpm typecheck` and `pnpm lint`
- `pnpm vitest run <new test file>`
- Manual: fresh profile, run onboarding, paste a real token, verify; then
  revoke the token in 1Password and verify the error path.

## Project structure

- `src/onboarding/` (or the existing onboarding step list): new optional step.
- Settings: matching section reusing the same component.
- `electron/onepassword-setup.mjs`: env-file write (0600), loader install,
  `op whoami` verification. One module, no wrapper layers.
- `resources/op-loader.sh`: the bundled loader script.
- `electron/onepassword-setup.node-test.mjs`: env-file format, 0600 mode, `ops_`
  prefix rejection, loader-no-overwrite, verification parse.

## Code style

Plain code, no runtime LLM calls (repo lock 2026-10-07). No em dashes in copy;
user-facing text goes through `pnpm copy:check`.

## Testing strategy

Unit tests for the host module using a temp dir and a stubbed `op` binary.
The real-token happy path is verified manually once per release on a Mac with
a real 1Password account; it is not automated (needs a live account).

## Boundaries

- Always: writes stay inside `~/.config/atomic/`. The env file is always
  0600. The loader is installed only when absent.
- Ask first: replacing an existing `service-account.env` or `op-loader.sh`
  requires user confirmation in the UI before any write.
- Never: prints or transmits the token. Never touches login keychain state
  (keychain opening stays a bot-side procedure using the loader, documented in
  the onepassword-service-account-unlock skill). Never stores the token in
  app state or analytics.

## Success criteria

- A new Atomic install on a Mac can complete the step in under two minutes
  with only the 1Password app and one paste.
- After the step, any bot on that machine can `op item get` from the scoped
  vault with `--vault`, with no fingerprint prompt.
- Wrong or revoked token produces a clear, actionable error, not a crash.

## Open questions

- Windows/Linux: 1Password service accounts work there, but the loader and
  keychain story differ. Defer until a real second-platform user exists.
- Should onboarding deep-link into the 1Password app's Developer section?
  Nice-to-have; 1Password exposes no stable URL scheme for it today.

## Verification

Manual fixture per `docs/verification/README.md`: isolated profile, never the
user's live Atomic data. Unit tests green in CI; typecheck and lint green.
