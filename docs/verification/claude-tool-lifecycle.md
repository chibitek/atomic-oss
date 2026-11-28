# Claude coordination and turn-scoped tools

“OpenMausBot: the turn ended” is an approval-broker denial, not evidence of
an internet outage. Browser capabilities also expire when their owning turn
ends; “unauthorized” after that boundary must not be repaired by giving a
worker permanent browser credentials.

The Claude driver keeps native background tasks disabled. Native subagents
can still work within the active turn; asynchronous work across bots uses
OpenMausBot's `delegate_bot` path, which owns each recipient's turn, approvals,
and completion receipt. Long-running native Bash commands can no longer
auto-background past the owning turn. This does not change approval modes or
disable sandbox protections.

Claude can emit a synthetic result with `origin.kind = "task-notification"`.
That result must not settle a submitted user turn or consume its permissions.
The regression fixture emits this result, then asks for WebFetch permission,
and only finishes the parent after the test releases a file gate.

The small `agents` and `ogb` MCP servers use `alwaysLoad: true` so the first
prompt includes coordination and approval tools. Other MCP servers retain
normal deferred loading. This prevents the deferred-lookup dependency; it
does not magically reconnect a crashed server or override a user's denied
tool policy.

Sources:

- [Claude MCP server loading](https://code.claude.com/docs/en/mcp#exempt-a-server-from-deferral)
- [Claude background-task setting](https://code.claude.com/docs/en/env-vars)
- [SDK result and background-task messages](https://code.claude.com/docs/en/agent-sdk/typescript)

Regression checks:

```sh
pnpm exec vitest run server/drivers/claude.test.ts server/drivers/agents-proxy.test.ts server/browser-proxy.test.ts
```

The turn boundary itself — a capability whose owning turn has been replaced
is refused with 401 even when its request body arrives late — is covered by
`server/index.test.ts` ("binds profile proposals to the capability's bot and
thread and rechecks late bodies"); every internal capability, the browser's
included, passes through that same gate.

For end-to-end verification, launch the isolated fixture described in
[README.md](README.md), then follow [Chat turns](chat-turns.md). Never use the
customer's running app to create test bots, approve requests, or rotate tools.
These fixture checks do not prove that a customer's real provider account or
network is healthy. Ask for their app version, Claude CLI version, and a
redacted diagnostic export if failures remain; do not request credentials.

## Rebuilt conversations

Editing a message or rebuilding context must start a new Claude session,
even when its old process is still idle. Ordinary follow-ups keep reusing or
resuming the current session. A transient retry after a reset resumes the
replacement session, not the abandoned one.

```sh
pnpm exec vitest run server/drivers/claude.test.ts server/turn-context.test.ts server/resume-recovery.test.ts
pnpm exec vitest run server/delta-context.e2e.test.ts -t "resets Claude's native context"
```

The second command launches a disposable server and fake CLI through the
shared verification launcher. It creates a conversation, edits the last user
message with `control-omb edit`, and checks the native launch, reset log,
active-branch replay and subsequent resume. Abandoned request/reply markers
must not reach the replacement prompt. It does not exercise a live Claude
account or claim automatic context compaction is implemented.

## A steer answered after the turn's result

A message typed while Claude is on the last model call of its answer is not
folded into that call. The CLI emits the turn's `result`, then answers the
message as a turn of its own on the same process, with the MCP servers and
tokens it was launched with. The driver holds a `result` that arrives with
steers pending until the CLI either starts that follow-up (its output and
`result` stay in the same harness turn) or stays quiet for 1.5 seconds.
Settling on the first `result` used to revoke the turn's capabilities while
the CLI was still answering, so the follow-up's `memory_update` came back
"unauthorized".

A refused internal call now tells the model why and what happens next, not a
bare "unauthorized".

```sh
pnpm exec vitest run server/drivers/claude.test.ts -t "steer"
pnpm exec vitest run server/late-steer-capability.e2e.test.ts
```

The e2e test launches the shared verification server, sends a turn through
`control-omb`, steers a message into it over the app's send route, and lets
the fake CLI (`FAKE_CLAUDE_STEER_AFTER_RESULT`, `FAKE_CLAUDE_STEER_TOOL`)
answer it after the first `result` by calling `memory_update` through the
real agents proxy. It proves the harness side of the race; it does not prove
the exact timing of a live Claude account.
