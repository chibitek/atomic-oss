# MCP catalog recovery, 2026-12-03

Configured connectors could disappear from a bot's tool catalog with no failure event. Existing health backoff handled emitted failures, but did not verify discovery at turn setup. Codex startup signals also omitted the Atomic conversation ID. Chibi itself had no incident recipient, so its connector incidents never reached Team incidents.

This change is application logic, not a standing instruction for each model:

- Direct and room turns check only the bot's permitted configured connectors. Discovery uses initialize/tools-list only, with three attempts and 30/90 second waits. Sign-in and existing failure backoff remain enforced. Removing a connector or stopping the turn cancels further attempts.
- Claude checks its running session through `mcp_status`, reconnects missing connectors through `mcp_reconnect`, and withholds the user message until the check succeeds. This covers reused sessions. Its result-size wrapper now exposes startup failure to this recovery owner instead of pretending to be a connected server with no tools. Result trimming remains enabled.
- Codex checks `mcpServerStatus/list`, including pagination and mounted aliases. It queues `config/mcpServer/reload` on retry. Since reload applies on the next active turn, the subsequent check validates the refreshed configured catalog rather than the stale loaded thread. No user turn or tool call is replayed.
- Exhaustion produces a visible dependency/blocker notice, routes an incident even for delegated work and Chibi's own conversations. Private Bot incidents remain private. Existing incident deduplication and loop limits remain in force.
- The selected fallback is explicit blocked work, not a durable automatic replay queue. A recovered connection continues the pending request before submission; exhausted work requires retry after reconnection. Unsupported live-inventory protocols fail visibly rather than pretending recovery succeeded.

## Evidence

The previous implementation history is PR #382 (failure backoff/incident signals, merged October 25) and PR #468 (ambient discovery isolation, merged November 1). PR #468 explicitly deferred reconnect/routine-retry follow-up. Session search found no implementation evidence for the December 1 assignment; this is not proof that no investigation occurred.

Focused driver, gate, incident, routine and prompt regression run: 388 passed, one pre-existing skip. Additional cancellation and permission-removal checks passed. TypeScript, lint and server build passed during implementation; the release still requires the full exact-commit gate.

Real installed Claude CLI: an intentionally failing local stdio fixture was restored during retry, reconnected through the SDK control channel, and reported connected. Repeated with Atomic's actual result-size gate enabled. Real installed Codex CLI: a failed local server was restored, config reload was queued, and the refreshed catalog returned its tool. Both checks sent zero model prompts and zero tool calls. These prove protocol recovery, not production service availability or installation.

Local evidence and runnable protocol checks: `/Users/user/workspace/Atomic/mcp-catalog-recovery/`.

Protocol references: installed Codex `app-server generate-ts` schemas and Claude 2.1.310 control request schema; official references at https://github.com/openai/codex/tree/main/codex-rs/app-server and https://code.claude.com/docs/en/agent-sdk/typescript .

## Delivery and rollback

Prepared release version: 0.1.220, since Windows/Linux 0.1.219 artifacts were already published. No iOS code changes in this fix. Merge/deploy authorized directly by Erick in this conversation. Release delivery, feeds, installation and Addigy must each be verified separately. Roll back source by reverting this change; never overwrite published versioned artifacts.

## Background sign-in isolation, 2026-12-17

Missing browser sign-in now records one unavailable state, without timed OAuth
retries or escalating failure counts. Legacy retry records load into that state.
Settings Test/Reconnect remains browser-allowed; successful connection clears it.
The bundled bridge refuses a new grant before callback coordination or PKCE files
are created. Existing token use and refresh precede the new-grant guard.

Discovery notices alone do not fail routine receipts. A gate must report an actual
stranded or refused tools/call before the routine failure tracker records it.
Health deduplication cannot suppress a later failed call on another run.

Runnable checks: build the bridge with `pnpm build:mcp-remote`, then run
`pnpm exec vitest run server/mcp-remote-bridge.e2e.test.ts server/mcp-auth-state.test.ts server/routines-tool-problems.test.ts server/mcp-gate.test.ts server/mcp-turn.test.ts`.
The isolated bridge check asserts zero verifier files; the state check spans the
old retry windows and restarts; the routine check finishes successfully with an
unused missing HeyGen connector and still fails on an attempted broken tool call.
These checks do not establish the cause of HeyGen's interactive callback failure.
No live sign-in or installed-app changes are part of this verification.

## Callback receipt status, 2026-12-17

The browser callback receives an authorization code before the bridge exchanges
it for tokens. Its page now says "Sign-in received" and directs the person back
to Atomic for final connection status, without automatically closing. It does not
claim that receiving the code establishes a working connection.

The isolated bridge regression intercepts the fixture browser launcher, submits
a callback to a local test server, rejects the token exchange with invalid_grant,
and checks that the bridge exits unsuccessfully with no saved token and no false
success message. Run `pnpm exec vitest run server/mcp-remote-bridge.e2e.test.ts electron/chibitek-oauth-page.test.mjs`.
This reproduces misleading completion reporting, not HeyGen's live failure cause.
