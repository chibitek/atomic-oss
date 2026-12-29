# Hermes MCP session capacity

Atomic and the matching Hermes gateway change raise the session count limit from
16 to 64. Atomic reserves up to four slots for built-in tools, leaving 60 for
configured connections. The existing 56,000-byte client budget and 65,536-byte
gateway budget remain in force; the count increase does not bypass transport,
name, scope or credential validation.

## Deployment dependency

Install the matching Hermes `gateway/session_local_mcp.py` change before enabling
this Atomic build. Older gateways reject lists above 16. This is a paired change,
not a standalone Atomic release. Existing running processes retain their old code.
Do not patch an installed signed Atomic bundle.

## Verification

Run `pnpm exec vitest run server/drivers/acp/mcp-limit.test.ts` in an isolated
checkout. The ACP fixture verifies new and resumed sessions with 21 external
servers plus four built-ins, the 64-server boundary, overflow reporting and the
unchanged byte guard. These tests do not prove real connectors are authenticated.

In the Hermes checkout, run `scripts/run_tests.sh
 tests/gateway/test_session_local_mcp_limits.py
 tests/acp_adapter/test_session_mcp_policy.py` (one shell command). The checks
cover the gateway count and payload boundaries, transport validation and session
ownership. Before calling the repair live, start a fresh Hermes process through
Atomic and verify read-only Mochii and Nexus calls in the affected bot.

Rollback requires reverting Atomic's client limit before restoring a 16-server
Hermes gateway, so new sessions cannot exceed the gateway's capacity.
