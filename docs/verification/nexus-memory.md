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
  across a restart). `server/paw/paw.test.ts` covers the PAW layers a bot
  loads and Suggest a change. `src/components/bot-settings/MemorySection.test.ts`
  renders each UI state.
- `server/nexus-memory/rules.test.ts` and `server/nexus-memory/client.test.ts` cover the pure rules and the stdio bridge transport: outcome extraction, surfaces, which
  files are kept, secrets, patient-data markers, path containment, tool text
  and the Settings body.

## Boundaries

- The harness reaches Nexus through the configured `nexus` MCP server. On a
  Chibitek install that is the mcp-remote bridge holding the person's Stiki
  sign-in; the tests use an HTTP entry instead. A signed-out bridge is backed
  off (1, 5, 15, 30 minutes) so it does not reopen the sign-in page.
- Nexus must have migration 017 applied (chibitek/nexus `nexus-writeback-source`)
  for the source fields and files tools to exist.
- `atomic://thread/...` origin URLs identify the thread; opening one from
  outside Atomic is not handled yet.
