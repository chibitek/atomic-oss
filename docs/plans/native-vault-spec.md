<!-- spec-to-ship: spec -->
# Spec: native Atomic Vault

## Objective

Implement the Vault shown in Erick's 2026-10-26 screenshot: saved logins,
payment cards and contact information, searchable in Settings and usable by
authorized bots without returning passwords or card numbers to a model.
This is a native feature, separate from the earlier 1Password evaluation.
Tracker: https://mochii.example.invalid/projects/080965c2-afad-47d4-8c56-97a390b7fd18?taskId=cf6e8443-e553-4ef2-8b68-3ef425550764

Research: https://prod.cursor.com/help/grok-bot/secrets (read 2026-10-26).
The vendor documents write-only passwords, masked cards, contacts, hints,
CSV import and secure form filling. Its implementation is not public, and
these claims are documentation, not an independently tested security audit.
Its account-wide bot access and automatic card use are not Atomic defaults.

## Tech stack

Existing TypeScript, Node crypto, Zod, React and Atomic settings primitives.
No new database, runtime LLM call or third-party connector. Existing API
authentication and provider-token storage remain unchanged.

## Commands

`pnpm exec vitest run server/vault/*.test.ts`
`pnpm typecheck`
`pnpm lint`
`pnpm test`
`pnpm build`
`pnpm spec:check docs/plans/native-vault-spec.md`
Use the isolated control:omb fixture for server/UI acceptance.

## Project structure

`shared/vault.ts`: bounded input contracts and redacted projections.
`server/vault/`: encrypted persistence, grants and trusted fill execution.
Settings and server routes will consume these contracts. A module existing
on a branch does not establish that Settings or autofill works.
Worktree: `/Users/user/repos/atomic-native-vault`, branch `Dev_Erick-native-vault`.

## Code style

Deterministic origin and grant checks, explicit output allowlists, generic
errors, no plaintext logging. Reuse atomic file writing. Fail closed on
missing encryption or unreadable data. Do not regenerate a key over an
existing vault. A bot receives metadata only, never encrypted blobs or keys.

## Testing strategy

Test owner/bot isolation, exact HTTPS origin matching, revoked and expired
grants, restart persistence, corruption, failed writes, and output redaction.
Use fictional values only inside temporary test fixtures. Secure filling
needs separate tests for navigation races, frames, screenshots, DOM reads,
recording, tool errors and replay. Run the real UI in an isolated fixture.
Do not use existing saved credentials for tests.

## Boundaries

- **Always:** require explicit selected-bot grants; keep secrets out of chat,
  PAW (Personal Artificial Workflows), Nexus, logs, backups and model tool results; show honest unavailable
  states; recheck authority at use time; use a distinct protected executor.
- **Ask first:** push, merge, release, live account use or purchases. The
  current request authorizes local implementation of this Vault feature.
- **Never:** change existing API auth/token storage; infer purchase authority
  from saving a card; silently fall back to plaintext; expose raw secret
  access to a model; claim secure autofill until alternate observation
  paths are tested. Card security codes are entered for an individual use,
  not persisted in the Vault.

## Success criteria

Settings supports add, edit, remove, category counts and search with no
secret read-back. Each item has an owner, explicit bot grants, purpose
hints and approved HTTPS destinations. Encrypted persistence survives a
restart, refuses corruption and does not leak through backups. Bots can
select and use approved entries through a trusted, destination-bound
executor. The executor keeps sensitive entry outside model observations.
Card use requires a separate purchase decision. Tests and isolated UI/API
acceptance pass. Platform limitations are visible, not silent fallbacks.

## Open questions

The existing browser runtime does not yet establish a secure fill boundary.
Prove that boundary before enabling secret use. Desktop key provisioning,
owner identity across paired devices, remote executor support, import and
native mobile management must be verified individually before claiming
full feature parity. Do not touch a real vault to resolve these questions.
