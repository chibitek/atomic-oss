<!-- spec-to-ship: plan -->
# Plan: Atomic model source

## Goal

Ship the loopback `/v1/*` gateway with `atomic/auto` failover over the local Ollama daemon, a `model`-scope token, and Settings setup for Codex and Claude Code, as the spec describes.

## Source spec

[spec.md](spec.md)

## Dependency graph

- Task 1 (ladder) and Task 2 (failover) are independent pure modules.
- Task 3 (auth scope) is independent and stops for its own approval.
- Task 4 (routes) needs 1, 2 and 3.
- Task 5 (Settings card and docs) needs 3 and 4.
- Task 6 (harness end to end) needs 5.

## Tasks

### Task 1: atomic/auto order

- Files: `server/model-gateway/ladder.ts`, `server/model-gateway/ladder.test.ts`
- Acceptance: given the configured list, the Ollama model list and the resting set, returns the engines to try in order, skipping resting and missing models.
- Verify: `pnpm vitest run server/model-gateway/ladder.test.ts`

### Task 2: try-next before first byte

- Files: `server/model-gateway/failover.ts`, `server/model-gateway/failover.test.ts`
- Acceptance: moves to the next engine on 401, 402, 429, 5xx, connection refused or a body `classifyEngineFailure` recognises, only before the first response byte; rests the failed engine in `EngineRestStore`; ends with one plain error naming the resting engines.
- Verify: `pnpm vitest run server/model-gateway/failover.test.ts`

### Task 3: model scope for assistant tokens

- Files: `server/request-auth.ts`, `server/connected-assistants.ts`, their tests
- Acceptance: a token minted with `model` reaches only `/v1/*`; no other scope reaches `/v1/*`; loopback Host required. Stops for Erick's explicit approval (auth).
- Verify: `pnpm vitest run server/request-auth`

### Task 4: /v1 routes with streaming pass-through

- Files: `server/model-gateway/route.ts`, `server/index.ts`, `server/model-gateway/route.test.ts`
- Acceptance: `models`, `responses`, `chat/completions` and `messages` stream through to the chosen upstream unchanged; `atomic/auto` uses Tasks 1 and 2; a concrete model name goes straight to that model; audit rows carry model and engine, never text.
- Verify: `pnpm vitest run server/model-gateway` with the fake upstream; `pnpm typecheck && pnpm lint && pnpm test`

### Task 5: Settings card and setup doc

- Files: Settings UI under `src/`, `docs/chibitek/model-source.md`
- Acceptance: one card mints or revokes the token, shows whether Ollama is reachable, and offers copy buttons for the Codex provider block and the Claude Code environment lines; editing `atomic/auto` order is possible there.
- Verify: UI check in an isolated fixture per `docs/verification/README.md`; `pnpm copy:check`

### Task 6: Harness end to end

- Files: PR test plan only
- Acceptance: Codex and Claude Code each finish a turn on `atomic/auto`, and again with the first engine forced to fail, with no error shown in the harness.
- Verify: recorded commands and output in the PR body

## Checkpoints

- After this spec and plan: Erick approves or edits the open questions.
- Before Task 3: explicit approval for the auth scope.
- After Task 4: review of the gateway against the fake upstream before any UI.
- After Task 6: GO/NO-GO record before merge.

## Risks

- Ollama's Anthropic or Responses endpoint differs from the real API in a way a harness notices: v1 is pass-through, so the gap is Ollama's; Task 6 catches it per harness.
- Failover after partial output would duplicate text: the rule is before first byte only, tested in Task 2.
- A leaked `model` token lets local processes spend Ollama cloud usage: loopback only, scope limited to `/v1/*`, revocable in Settings, every call audited.
- PHI reaching a `:cloud` model: open question for Erick and Security; no default change until decided.
