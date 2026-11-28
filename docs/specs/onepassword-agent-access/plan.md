<!-- spec-to-ship: plan -->
# Plan: 1Password agent access as a setup option

## Goal

Ship the optional "1Password agent access" step from
`docs/specs/onepassword-agent-access/spec.md`: onboarding step plus Settings
section, backed by one Electron host module that writes the 0600 env file,
installs the loader, and verifies with `op whoami`.

## Source spec

`docs/specs/onepassword-agent-access/spec.md`

## Dependency graph

Task 1 (host module + tests) -> Task 2 (UI step and Settings section) ->
manual verification pass. Task 1 is independently mergeable.

## Tasks

### Task 1: Electron host module `electron/onepassword-setup.mjs`

Write `~/.config/atomic/service-account.env` (0600), reject non-`ops_`
tokens. Install bundled `resources/op-loader.sh` only when absent. Verify via
`op whoami`, parse `User Type: SERVICE_ACCOUNT`.

Acceptance criteria: env-file format, 0600 mode, prefix rejection,
loader-no-overwrite and verification parse all covered in
`electron/onepassword-setup.node-test.mjs` with a temp dir and stub `op`.

Verify: `pnpm vitest run electron/onepassword-setup.node-test.mjs` green;
`pnpm typecheck` and `pnpm lint` green.

### Task 2: Onboarding step and Settings section

Optional onboarding step (skipped cleanly when declined) and a Settings
section rendering the same component: explanation, token field, Verify
button, result state (configured, verified at, error with fix). macOS gate:
other platforms show unavailable with reason.

Acceptance criteria: fresh-profile manual run reaches verified state in
under two minutes. The revoked-token path shows the actionable error. Copy passes
`pnpm copy:check` (no em dashes).

Verify: manual fresh-profile verification on a Mac with a real 1Password
account, per `docs/verification/README.md`.

## Deferred (next increments)

- Windows/Linux support.
- 1Password deep-link into the Developer section if a stable scheme appears.
- Token rotation reminder.

## Risks

- Token pasted with whitespace or wrong type: caught by the `ops_` prefix
  check and the `op whoami` verify, both covered by tests.
- Loader drift on machines that already have one: install-if-absent plus a
  version comment in the bundled script; never overwrite silently.

## Checkpoints

- After Task 1: unit tests, typecheck, lint green on the branch.
- After Task 2: manual fresh-profile verification on a Mac with a real
  1Password account, per `docs/verification/README.md`.
