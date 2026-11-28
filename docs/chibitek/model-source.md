# Atomic Engine from Claude Code and Codex

Erick's rule (2026-11-15): from Claude Code and Codex, Atomic Engine shows up two ways. It's an **agent**
they can hand work to, and it's a **model**, `atomic/auto`. Both run on this computer only and use a
connected assistant's token from Settings → Connected assistants. The token file is referenced by
path and never written into a config.

## As an agent: the `atomic_engine` tool

Atomic's MCP server (`scripts/mcp-server.ts`, connected-assistant mode) offers `atomic_engine` beside
`start_thread` and `wait_thread`. Claude Code or Codex sends a task. Atomic opens a new thread named
"Atomic Engine (Auto)" with Chibi (or a bot you name), sends the task, waits, and returns the reply.
Atomic Engine (Auto) does the work: subscriptions first, then free and local models, with automatic
failover. If the bot is pinned to a different engine, the tool refuses instead of running there.
Approvals still go through Atomic: when the reply status is `needs-person`, answer the card in Atomic
and call `wait_thread` again.

- **Claude Code:** Settings → Connected assistants → Claude Code → Connect (already there).
- **Codex:** Settings → Connected assistants → Code editors → **Codex** → Connect. This writes only
  `[mcp_servers.atomic]` and `[mcp_servers.atomic.env]` to `~/.codex/config.toml` (or
  `$CODEX_HOME/config.toml`). It backs the file up first, and Disconnect removes just those tables.

## As a model: `atomic/auto`

Atomic serves OpenAI- and Anthropic-shaped model calls at `http://127.0.0.1:8799/api/v1`
(`server/model-gateway/`). They're under `/api/` because the desktop app's static files answer every
other GET path.

| Path | Format | Used by |
|---|---|---|
| `GET /api/v1/models` | list | everyone; `atomic/auto` comes first |
| `POST /api/v1/responses` | OpenAI Responses | Codex |
| `POST /api/v1/chat/completions` | OpenAI Chat Completions | OpenCode, Cline |
| `POST /api/v1/messages` | Anthropic Messages | Claude Code |

`atomic/auto` walks Erick's locked backup order on the local Ollama daemon: `glm-5.3:cloud`,
`deepseek-v4-pro:cloud`, `qwen3.5:cloud`. Next come Ollama's other `:cloud` models, which use the Ollama
Teams subscription, and then the models running on this computer. A model that returns a limit,
sign-in, missing-model or server error is skipped **before the first byte** reaches the harness. One
that hits a usage or rate limit rests for 10 minutes. Once bytes are flowing, the gateway never fails over.

The gateway never routes a model call through a Claude or ChatGPT sign-in. Proxying another harness's
raw calls through those plans is outside their terms (spec, Boundaries). Those subscriptions are still
reachable from Claude Code and Codex through the `atomic_engine` tool, which runs a real Atomic turn.

Each call is logged with the model asked for, the model used and any failovers. Prompt and completion
text are never logged. A call without a connected assistant's token gets 401. A call from another
computer, or one that comes through a tunnel with a non-loopback Host, gets 403.

### Codex

```toml
# ~/.codex/config.toml
[model_providers.atomic]
name = "Atomic"
base_url = "http://127.0.0.1:8799/api/v1"
env_key = "ATOMIC_TOKEN"
wire_api = "responses"
```

Then run `ATOMIC_TOKEN="$(cat <token file>)" codex -c model_provider=atomic -m atomic/auto "say hi"`.
The token file is the `ATOMIC_ASSISTANT_TOKEN_FILE` path that Connect wrote under
`[mcp_servers.atomic.env]`.

### Claude Code

```sh
ANTHROPIC_BASE_URL=http://127.0.0.1:8799/api ANTHROPIC_AUTH_TOKEN="$(cat <token file>)" \
  claude --model atomic/auto
```

## Not yet

- There's no Settings card yet that prints these lines with the token path filled in (spec, Project
  structure). The setup lines above are the manual version.
- The only upstream is Ollama. Atomic's xAI, Mistral, OpenAI and Anthropic keys would need format
  translation (spec, Open questions; Erick decides).
