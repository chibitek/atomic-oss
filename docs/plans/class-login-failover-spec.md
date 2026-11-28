<!-- spec-to-ship: spec -->
# Class failover for an expired provider login

## Objective
An expired provider login must not end a class-managed conversation when another eligible engine is available. Recognize the observed Hermes login diagnostic even when delivered as ordinary assistant text with a successful completion, then use Atomic's existing class ladder.

## Tech stack
TypeScript, the existing FailoverGate and engine-failure classifiers, Vitest and isolated real-server fixtures. No new dependencies or runtime model calls.

## Commands
- `pnpm exec vitest run server/login-expired-failover.test.ts server/engine-failure.test.ts server/engine-failover.test.ts server/engine-failover.e2e.test.ts`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- `pnpm build`

## Project structure
- `server/engine-failure.ts`: recognize the full expired-login diagnostic and hold its streaming prefix.
- `server/engine-failover.ts`: route that failed reply through existing fallback; respect cancellation and terminal harness stops.
- `server/login-expired-failover.test.ts`: deterministic classifier and gate regressions.
- `server/testing/fake-acp-cli.ts` and `server/engine-failover.e2e.test.ts`: reproduce the observed reply through ACP and verify same-class completion over HTTP and SSE.

## Code style
Reuse the existing reply-failure mechanism. Match the complete diagnostic rather than arbitrary discussion of login problems. Do not broaden account access or change class selection policy.

## Testing strategy
First reproduce the failure with a failing test. Then prove the same request finishes on another Plata engine without a duplicate user message or leaked diagnostic. Verify a terminal MCP protocol error also advances using the existing generic-error path. Negative tests cover explanatory prose, tool output, cancellation, and terminal spending limits. All runtime mutations use temporary homes and offline test engines, never the live app.

## Boundaries
### Always
Preserve class selection, computer restrictions, account boundaries, spending checks, and user cancellation. Track work in Mochii. Record actual command results.
### Ask first
Push, merge, production release or deployment.
### Never
Modify credential storage, keys, live conversations, unrelated branches, or quality baselines. Treat the authentication message as a failure to route, not an invitation to change credentials.

## Success criteria
- The exact reported login diagnostic is classified as a recoverable account failure, not successful assistant output.
- Streaming fragments remain hidden until classification; ordinary explanations are released unchanged.
- The isolated server completes the request on the next available model in Plata and records one fallback.
- No automatic retry occurs after cancellation or a terminal harness stop.
- A terminal MCP protocol failure uses existing fallback; a recovered warning does not trigger a switch.
- Typecheck and build pass. Any existing whole-repository failures are explicitly separated from verified regression checks.

## Open questions
No implementation questions. GitHub fetch is unavailable in this shell, so remote freshness remains unverified. A release requires separate approval.

## Implementation plan
1. Reproduce the successful-reply error in a focused regression test.
2. Extend the existing diagnostic matcher and cancellation guards.
3. Exercise the production server and ACP transport in an isolated fixture.
4. Run repository checks, review the complete diff, and document any remaining baseline failures before requesting release actions.
