# Model identity evidence

Run locally in a disposable fixture; never mutate the installed app's data.

```sh
pnpm exec vitest run server/model-evidence.test.ts server/drivers/openai-chat.test.ts server/usage-attribution.e2e.test.ts server/engine-failover.test.ts server/engine-failover.e2e.test.ts server/drivers/claude.test.ts server/drivers/codex.test.ts
pnpm lint
pnpm build
```

The tests cover response identity in JSON and SSE, missing metadata, persisted
history after restart, retries, model switching, late old-attempt events, thread
and bot separation, owner-only HTTP access, and the existing incident/fallback
path. The server fixture deliberately returns a different reported model so the
query must count the mismatch rather than echo its expected model.

Query as an authorized workspace owner:
`GET /api/bots/:botId/model-evidence?threadId=:threadId&from=YYYY-MM-DD&to=YYYY-MM-DD`.
The date range defaults to the usage-ledger range and is capped at one year.
The response includes rows, metrics, current/last logical turn IDs, interruption
state and telemetry write failures. Monthly append-only JSONL lives in the
workspace data directory's `model-evidence/` folder beside `usage/`.

For a UI check, launch the isolated chat preview described in [chat-ui.md](chat-ui.md).
Open **Model details**, verify counts against the HTTP response, inspect the latest
turn and evidence labels, change the date range, refresh, and close with Escape.
Use the mounted Atomic browser tools when required by the active harness.

Verification on 2026-10-27: 366 tests passed, one pre-existing skipped test; full
lint and app build passed. A separate real local Ollama run through the changed
OpenAI-compatible driver and ledger confirmed `qwen3:8b`, response `chatcmpl-398`,
with one observed/confirmed call, coverage 1, mismatch rate 0 and fallback frequency
0. The server fixture separately proved persisted HTTP history and fallback
metrics. Browser verification completed on 2026-10-27 using the mounted Atomic browser
in a separate background Chromium profile. The real renderer at
`http://127.0.0.1:5174/__threads.html` displayed a fresh local Ollama response
through the isolated server: `qwen3:8b`, response `chatcmpl-793`, turn
`834a6f98-8702-46d7-ad76-a0a623fc2111`. The view showed one observed and confirmed
call, 100.0% coverage, 0.0% mismatch and zero fallback turns, matching the HTTP
ledger. Refresh preserved those results. A separate fake-engine turn displayed
its deliberate mismatch at 100.0% with distinct session/response labels.

Local evidence is in `.omb-scratch/model-evidence/`: `real-ollama-ui.png`,
`fixture-ui.png`, `real-ollama-api.json`, and `reproduce-real-preview.ts`.
The screenshots come from the mounted browser's viewport capture, not a mockup.
Date-field replacement was refused by the browser tool, and background Escape
had no verified effect; those two interactions remain unverified. The installed
app and its data were untouched. No push, merge or release.
