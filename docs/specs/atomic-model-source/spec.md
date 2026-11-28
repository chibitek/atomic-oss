<!-- spec-to-ship: spec -->
# Spec: Atomic model source (local model gateway with automatic failover)

## Objective

Let commercial harnesses on Erick's Mac (Codex, Claude Code, OpenCode, Cline, Studio Swift) pick Atomic as a model source, the way `ollama launch` adds Ollama models to their pickers today. Each harness keeps its own tools and UI; Atomic answers its model calls.

Atomic adds one model, `atomic/auto`, that walks an ordered list of engines and moves to the next one when an engine hits a usage limit, rate limit, sign-in failure or provider error, before any output has reached the harness. It also lists each engine as its own model.

Why now: on 2026-10-24 a Codex thread on Mochii iOS stopped dead at a workspace spend cap while `glm-5.3:cloud` sat unused in the same picker. Switching was manual. Studio Swift needs the same source instead of its own API key.

Scope limit: only engines Atomic reaches through an API or the local Ollama daemon sit behind the gateway. Subscription engines (Claude and ChatGPT sign-ins driven through Claude Code and Codex) stay out: proxying another harness's raw calls through them is outside those plans' terms. They remain reachable through Atomic bots and the MCP server.

## Tech stack

- TypeScript on Node, inside the existing Atomic server (`server/index.ts` HTTP listener on 127.0.0.1, port `OMB_PORT`, default 8799).
- Upstream for v1: the local Ollama daemon at `http://127.0.0.1:11434/v1` (already known to `server/drivers/local-inject.ts`). It serves local models and the signed-in `:cloud` models, and speaks the three wire formats harnesses use: OpenAI Responses (Codex, `wire_api = "responses"`), OpenAI Chat Completions (OpenCode, Cline, Cursor) and Anthropic Messages (Claude Code via `ANTHROPIC_BASE_URL`).
- Reused: `classifyEngineFailure` (`server/engine-failure.ts`), `EngineRestStore` (`server/engine-rest.ts`), connected-assistant tokens (`server/connected-assistants.ts`).
- No new dependencies.

## Commands

- `pnpm typecheck`
- `pnpm lint` (includes ratchets and `pnpm spec:check --templates`)
- `pnpm test` (focused: `pnpm vitest run server/model-gateway`)
- `pnpm spec:check docs/specs/atomic-model-source/spec.md` and `.../plan.md`
- Manual: `codex -c model_provider=atomic -m atomic/auto "say hi"` against an isolated fixture server, per `docs/verification/README.md`.

## Project structure

- `server/model-gateway/route.ts`: the `/v1/*` routes (`models`, `responses`, `chat/completions`, `messages`), pass-through streaming.
- `server/model-gateway/ladder.ts`: the `atomic/auto` order, pure, with tests.
- `server/model-gateway/failover.ts`: try-next-before-first-byte logic, pure, with tests.
- `server/request-auth.ts`: a new `model` scope for assistant tokens, allowing only `/v1/*`.
- `server/index.ts`: mount the routes.
- Settings: a "Use Atomic in other apps" card that mints the token and shows the Codex and Claude Code setup lines.
- `docs/chibitek/model-source.md`: user-facing setup.

## Code style

House style from `CONTRIBUTING.md`: plain functions, comments that say why, pure logic separated from I/O so it tests without a server. Code first, not AI first: routing, failover and model lists are deterministic code; the gateway adds no runtime LLM call of its own.

## Testing strategy

- Unit: `ladder.ts` (order, skips resting engines, honors the configured list) and `failover.ts` (fails over on 429, 402, 401, 5xx, connect refused and a recognised limit body before the first byte; never after a byte is sent; stops after the list ends with one plain error).
- Integration: a fake upstream on a random port standing in for Ollama, driven through the real route with a `model`-scope token; checks streaming pass-through for all three formats and a mid-list failover.
- Auth: a `model` token is refused on every `/api/*` route; a client-scope token without `model` is refused on `/v1/*`; non-loopback Host is refused.
- End to end (manual, recorded in the PR): Codex and Claude Code each complete one turn on `atomic/auto`, then again with the first engine forced to fail.

## Boundaries

- **Always:** loopback only; require a `model`-scope token on every `/v1/*` call; log each call (model asked, engine used, failovers) to the existing assistant audit log without prompt text; run typecheck, lint and the full suite before each commit.
- **Ask first:** the new token scope (auth change, always-stop list); adding any non-Ollama upstream; any format translation between Anthropic and OpenAI shapes; exposing the gateway beyond loopback or through the tunnel.
- **Never:** route a request through a Claude or ChatGPT subscription sign-in; store or log prompt or completion text; change Ollama's own config or the user's harness config files without a click in Settings; send PHI, Captures or client SIEM content to a `:cloud` model by default.

## Success criteria

- `GET /v1/models` with a valid token lists `atomic/auto` plus each available Ollama model.
- Codex with an `atomic` provider block completes a turn on `atomic/auto`; with the first engine made to fail, the same turn finishes on the next one and Codex shows no error.
- Claude Code with `ANTHROPIC_BASE_URL` pointed at Atomic does the same.
- Requests without the token, or from a non-loopback Host, get 401 or 403.
- All new tests pass; ratchets do not grow.

## Open questions

- Default `atomic/auto` order: Erick's locked backup order (`glm-5.3:cloud`, `deepseek-v4-pro:cloud`, `qwen3.5:cloud`) or a new Settings list? Decides: Erick. Plan assumes the locked order as the default, editable in Settings.
- Phase 2 upstreams (xAI, Mistral, OpenAI or Anthropic API keys) need format translation; in or out of the first release? Decides: Erick. Plan leaves them out.
- `atomic launch <harness>` as a command (like `ollama launch`) versus Settings buttons only. Atomic has no CLI entry today. Decides: Erick. Plan ships Settings buttons.
- A PHI guard for `:cloud` engines: block by bot or folder, or leave to the harness? Decides: Erick with Security.
