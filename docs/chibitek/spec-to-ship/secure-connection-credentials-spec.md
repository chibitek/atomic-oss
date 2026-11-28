<!-- spec-to-ship: spec -->
# Secure connection credentials

## Objective
Let a person enter a password, API key or token for a named HTTPS MCP connection
in a hidden chat card, with direct encrypted storage and no secret returned to the bot.

## Tech stack
Existing TypeScript server, React credential card, OS-encrypted MCP store and
request-bound HPKE phone transport. No new dependencies or runtime model calls.

## Commands
Run the focused suite in `docs/verification/connection-credentials.md`, then
`pnpm build`, `pnpm lint` and `pnpm test`.

## Project structure
Shared card metadata lives in `shared/credential-request.ts`. Destination validation
lives in `server/connection-credential.ts`. Card creation uses the existing secure-card
lifecycle, React card and native phone transport.

## Code style
Reuse existing validation and persistence. Never add arbitrary config-path writes.
Keep secret processing out of tool responses, messages and clipboard operations.

## Testing strategy
Use an isolated server fixture with a fake engine and private-store acknowledgement.
Test failed saves, save/resume, duplicate and agent submissions, redaction,
destination changes, phone binding, UI labels and existing provider-card behavior.

## Boundaries
### Always
Show the destination and field, require encrypted storage, recheck access and policy,
keep all unrelated settings, and distinguish saving from successful authentication.
### Ask first
Push, merge, release and production deployment need separate owner approval.
### Never
Return secret values to the model, persist them in chat/plain configuration, add a
plaintext fallback, or perform fleet writes as part of configuring this connection.

## Success criteria
A non-allowlisted HTTPS MCP service can receive its credential through the existing
secure card. The saved value is available to the configured connection, while the
bot sees only completion. Read-only authentication verification follows separately.

## Open questions
None for implementation. Physical-device acceptance and live Addigy authentication
remain release verification steps; no real service key is used in fixture tests.
