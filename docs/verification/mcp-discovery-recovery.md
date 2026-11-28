# MCP discovery race and recovery proposal

## Implemented in this branch

Atomic Engine receives `HERMES_ACP_SKIP_CONFIGURED_MCP=1` from the custom ACP
driver. Its existing opt-out disables ambient config discovery while retaining
Atomic's per-session MCP registrations. Other custom engines are unchanged.
No user's engine configuration, account, or token is changed.

Run the isolated child-process regressions:

```sh
pnpm exec vitest run server/drivers/acp/custom.test.ts server/drivers/acp/hermes-memory-lock.test.ts server/mcp-turn.test.ts server/mcp-health.test.ts
```

The custom driver test launches a disposable ACP child and reads back the
actual child environment for Atomic Engine and another custom engine. Both
complete a turn. This verifies the process boundary; it does not simulate a
remote server outage or prove real routine recovery.

## Incident evidence, 2026-10-29 12:30 UTC

Routine `9cf74ce8-b979-4efc-b1c4-c370eaba515b`, run
`e3657bae-f003-4371-b805-55ca68a8aec3`, thread
`93610e2a-d497-4afc-8fe5-ede591d673b8`:

- Native `session/new` at 12:30:15.013 included Mochii and Nexus gate specs.
- Tool search at 12:30:22.645 had 159 available tools but neither server's
  full tool set. The second search also found no Mochii tools.
- The assistant ended at 12:30:42.683 asking whether to retry. The routine
  receipt says completed, although the sweep was not performed.
- The engine startup log contains other MCP servers but no corresponding
  Mochii or Nexus session startup. Ambient config has both names enabled.
- No usable 12:30 upstream transport error was retained. A server crash at
  12:34:56 is later and cannot explain the earlier discovery failure.

Atomic Engine starts ambient discovery in `acp_adapter/entry.py`. Its
`tools/mcp_tool_discovery.py::_select_new_servers` excludes a name already in
`_server_connecting`. Session registration can therefore return without
waiting for the ambient connection, after which the model's tool snapshot is
created. A local, network-free probe of that selector reproduced exclusion
while the name was connecting and eligibility after clearing that state.
This is a demonstrated race consistent with the trace, not proof of the
historical transport failure or a Mochii outage.

## Recovery proposal, not implemented in this branch

### 1. Connection readiness before the model

Use one owner for each session's configured mounts. Extend the existing gate
and chat MCP client, rather than adding a second credential-bearing client.
Require initialize plus successful tools/list, including all pages, before
reporting readiness. Empty lists can be legitimate; a protocol failure or
missing mount is different from a successfully listed empty server.

Retry transient startup or listing failures twice with 1 s and 3 s delays,
within one overall connection deadline. Sign-in-required is an actionable
failure, not a transient retry. Stop cancels timers and children. Reconnect
after a mid-turn disconnect and refresh the engine's tools where its protocol
supports that. Never replay an unanswered tools/call: its side effects may
already have happened. Settle it as unknown outcome and continue recovery
through a reconciliation turn. Engines that cannot refresh tools need a new
session containing the prior execution receipt, not blind prompt replay.

### 2. Durable routine outcome and retry

Implemented so far: the receipt. A gate signal against a run's thread (a
server that would not start, or one that stopped mid-turn) is folded in
before the ended turn settles the run, and the run is filed as failed with
the reason instead of completed (`server/routine-tool-problems.ts`,
`server/routines-tool-problems.test.ts`). The failure reaches the Chief
through the existing routine-failed path. Not implemented: per-server
fingerprints, `failureKind`, durable retries, and failures that arrive as an
expired per-turn token and not as a gate signal.

Drain gate signals before `RoutineManager.handleRuntimeEvent` consumes
turn.completed. Currently index.ts does the reverse, and routines.ts treats
an ok model turn as successful work. Track failures by run, thread, turn and
server fingerprint, including mounts skipped by a health backoff. A stale
signal from an earlier generation must not fail a newer run.

Persist failed status with `failureKind: tooling`, failed server names,
attempt number, retry lineage, and next retry time. Use existing failed
status to preserve consumers; expose the tooling reason explicitly. Queue
two durable retries at 15 and 30 minutes after the initial failure. Reuse the
routine snapshot and its authorization boundary. Restart reloads due retries;
Stop, deletion, disablement and superseding runs cancel them. Enforce the
existing concurrency limit and one active retry per lineage.

Before any model/tool execution, a retry can rerun the original task. After
execution begins, a recovery turn must inspect prior receipts and resume
unfinished work. An unknown write outcome needs reconciliation, not replay.
Retain original failed receipts even after a later attempt succeeds.

### 3. Incident and notification ownership

Every affected run gets a Team incident immediately, keyed by run/attempt and
server to deduplicate repeated signals. Global server cooldown must not hide
failures from another bot's Chief. The incident records the queued retry so
the Chief's retry_thread path and scheduler cannot both launch it. Escalate
unknown write outcomes for reconciliation immediately, without calling them
successful or asking an unstructured retry question.

Persist one owner-notification marker per retry lineage and send it only
after both delayed attempts fail. Recovery clears pending escalation. Update
the existing mcp-unavailable incident instructions, which currently say no
retry is needed. Keep the owner notification free of raw server output,
credentials, and full prompts.

### Acceptance checks before shipping recovery

- Server fails its first initialize, then connects and lists tools before
  the model starts; exhausted failures never become completed receipts.
- Listing fails or hangs after initialize; readiness remains false.
- Disconnect during tools/call produces one unknown outcome and no replay;
  reconnect restores later calls.
- Fake-clock tests cover retries at +15/+30 min, restart, cancellation,
  disablement, deletion, concurrent scheduler ticks, and one owner notice.
- Two bots failing during one global cooldown each receive a Team incident;
  duplicate signals for one run do not duplicate incidents or retries.
- An isolated routine fixture verifies failed receipt, queued retry,
  successful recovery and cleared escalation without touching live routines.

The full recovery design requires implementation and those tests. The small
startup-race patch alone does not fulfill the end-to-end retry requirement.
