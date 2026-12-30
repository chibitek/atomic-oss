# Nexus write-back and read-back

The cardinal rule (0.1.124): every settled bot turn writes an outcome to the
person's Nexus, handoffs, documents and media are uploaded, and sessions read
Nexus back. Verified against a loopback fake Nexus, never a real account.

## Drive and evidence

```sh
pnpm exec vitest run server/nexus-memory/
```

- `server/nexus-memory/nexus-writeback.e2e.test.ts` launches the isolated fixture with
  `launchVerificationServer(..., nexusFixtureMcp)`, which mounts
  `server/testing/fake-nexus-mcp-server.ts` as the `nexus` MCP server. It sends
  a turn with an attached file while the fake engine "writes" a handoff, then
  asserts the outcome (with surface, bot, thread id, origin URL, scope), both
  uploads, that no local data path reached Nexus, and that the next session's
  prompt carries the read-back.
- `server/nexus-memory/nexus-memory.test.ts` drives `NexusMemory` over real MCP HTTP: per-turn
  outcomes and dedupe, file kinds and checksums, size cap and media switch,
  secret refusal and masking, HIPAA (workspace, MDM, bot, path), Private Bot
  privacy (its writes in the personal scope, each signed with this computer's key; company
  bots never read its memories or files on any path; it reads work memories only when allowed
  and never changes them; unsigned fallback while Nexus can't take the key; a connection
  marked Personal that company bots stop using), read-back budget and cache, and the offline
  outbox surviving a restart and sending each write once.
- The same e2e drives bot settings > Memory through the real routes
  (`/api/nexus-memory/bots/:id`, its `memories` list, search, PATCH and
  DELETE) and proves the local MEMORY.md is mirrored to one Nexus memory per
  bot, updated in place.
- `server/nexus-memory/nexus-memory.test.ts` also covers each bot's memory state (connected, not
  connected, off, HIPAA bot, Private Bot), scope-checked edit and forget, and
  the MEMORY.md mirror (the Private Bot's as a signed personal memory, secrets masked, kept
  across a restart). `server/paw/paw.test.ts` covers the PAW (Personal Artificial Workflows) layers a bot
  loads and Suggest a change. `src/components/bot-settings/MemorySection.test.ts`
  renders each UI state.
- `server/nexus-memory/lanes.test.ts` is the table of which call goes on
  which lane, and what each lane starts. `server/nexus-memory/lane-isolation.test.ts`
  runs a stand-in bridge per lane with a file upload that is never answered:
  every other call keeps answering on its own bridge, Nexus stays "connected",
  only the file-transfer bridge is restarted, it starts lazily and stops when
  quiet, and a small write queued behind a slow file is sent at once.
  `server/nexus-memory/lane-bridge.e2e.test.ts` runs the real bundled bridge
  against a local MCP server: a bridge started the old way ends on an 8.7 MB
  file, and the same file and a 25 MiB file are saved on the bulk lane.
- `server/nexus-memory/rules.test.ts` and `server/nexus-memory/client.test.ts` cover the pure rules and the stdio bridge transport: outcome extraction, surfaces, which
  files are kept, secrets, patient-data markers, path containment, tool text
  and the Settings body.

## Boundaries

- The harness reaches Nexus through the configured `nexus` MCP server. On a
  Chibitek install that is the mcp-remote bridge holding the person's Stiki
  sign-in; the tests use an HTTP entry instead. Its handshake runs on its own
  30 second clock, so a caller's short read-back budget never kills it. After
  a failure Atomic retries once (reads, or a handshake that failed), then
  waits 15 s, 30 s, 1 min and at most 2 min, so a signed-out bridge does not
  reopen the sign-in page. Errors say which part failed: server, auth,
  timeout, unreachable or bridge.
- There are two connections, called lanes, and every call is put on one from
  its tool name and arguments in one place (`server/nexus-memory/lanes.ts`).
  **Interactive** carries what a person or a bot waits for: memory search,
  list and write, the read-back, About me, the relay, and `files_get` (which
  returns a file's details and a link, never its bytes). **Bulk** carries
  anything that moves file bodies: `files_write`, the PAW push and pull, and
  any call with more than 256 KiB of text. Each lane has its own bridge
  process, its own wait after a failure and its own restarts
  (`server/nexus-memory/lane-clients.ts`). Both use the same sign-in.
- The interactive bridge is shared by every turn and kept for 15 quiet
  minutes. The bulk bridge is started only when a transfer is due, sends one
  call at a time, and is stopped after 1 quiet minute. A transfer that runs
  out of time stops the bulk bridge only; the next transfer starts a fresh
  one. Nothing on the bulk lane starts a wait, pauses the read-back or fails a
  call on the interactive lane. The log says when the bulk bridge starts and
  stops and when a transfer times out, with sizes and durations.
- The mcp-remote bridge reads at most 10 MiB in one line of its stdin, and a
  longer line ends the bridge and every call on it. A file travels as base64
  in one line, so until Dec 23, 2026 a file over about 7.6 MB could never be sent
  and took the shared bridge down on every try. Atomic's bundled bridge now
  reads up to 40 MiB when it is started for the bulk lane
  (`ATOMIC_MCP_STDIN_MAX_BYTES`, see `resources/mcp-remote/VENDORED.md`), which
  fits the largest file Nexus takes (25 MiB). A call longer than its bridge
  reads is refused on this computer instead of being sent
  (`server/nexus-memory/lane-spec.ts`). An mcp-remote that is not the bundled
  one (`npx mcp-remote`) keeps the 10 MiB limit.
- The outbox is sent as two queues, one per lane, each oldest first and each
  stopping at its own first failure, so a slow or failing file never holds
  back the memory written after it. Settings > Memory reports files apart from
  everything else: "Files waiting to upload" and "File upload problem".
  "Send now" waits for the small writes only. `GET /api/nexus-memory` adds
  `uploads` (waiting, lastError) and `link` (the state of Nexus itself, from
  the interactive lane only, with the bulk lane's wait under `transfers`).
- Nexus must have migration 017 applied (chibitek/nexus `nexus-writeback-source`)
  for the source fields and files tools to exist.
- `atomic://thread/...` origin URLs identify the thread; opening one from
  outside Atomic is not handled yet.
