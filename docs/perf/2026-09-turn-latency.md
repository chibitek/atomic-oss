# Turn latency and prompt size: September 2026

Branch `perf/turn-latency`. Owner complaint: Atomic feels much slower than
running the same engine directly (Hermes / `atomic acp`), for example when a
bot is asked to open a zip file.

All measurements were taken on the owner's M5 Max (macOS, Node 26) against
isolated fixtures: temporary HOME and data directory, repository fake
engines, or the real CLIs pointed at a local recording endpoint that answers
with a canned reply. No real model tokens were spent and nothing was sent to
a bot. Live figures come from read-only GETs against the owner's running
Atomic and its usage ledger.

## Summary

| Finding | Before | After |
|---|---|---|
| Codex: personal `config.toml` MCP servers started per turn | 15 on the owner's desktop | 0 (opt back in with `features.codexUserMcp`) |
| Codex: turn/start to first model request, 2 personal servers with a 2 s init (real codex 0.154) | 1,111 ms | 83 ms |
| Claude: system prompt changes in a 6-turn orchestrator conversation (each one re-bills the whole cached history) | 2 | 0 |
| Claude: `--append-system-prompt-file` for the benchmark Chief | 32,054 B | 14,585 B (stable half only) |
| ACP (Atomic Engine / Hermes): instruction bytes added to the agent's history over 6 turns | 192,575 B | 50,052 B |
| Codex: full instruction copies injected into the thread over 6 turns | 2 (65 KB) | 0 |
| Codex: instruction bytes added to the thread over 6 turns | 97,296 B | 50,050 B |
| Harness setup, POST to engine dispatch | not measured before | 15-36 ms (new `OMB_TURN_TIMING=1`) |

The benchmark conversation is `scripts/bench-turn-prompt.ts`: the built-in
Chief with 12 teammates, a 15 KB `MEMORY.md`, six turns in which one
teammate starts and stops working and one memory line is added. The same
script was run on `origin/main` and on this branch.

## 1. Per-turn prompt size by component

### Live evidence

- Usage ledger (`~/.atomic-app/usage/2026-09.jsonl`): every fresh Chibi
  thread on Claude starts at 94,708 to 96,727 input tokens with 0 cached
  (for example "Claude Code connection test" 96,073 in / 45 out, about
  $0.38 of cache writes for one word of output).
- Later Chibi turns on Claude run 99k to 1.04M input tokens. Chibi and CoS
  on Hermes / Atomic Engine (ACP) have medians of 720k and 987k: the ACP
  history grew by the full system prompt on every message (section 3).
- `GET /api/bots/<Chibi>/system-prompt` on the live app: 49,975 bytes
  (about 12.5k tokens), of which memory 25,173 B, team roster 12,390 B,
  skills index 4,214 B, browser 1,915 B, soul 1,560 B. The preview omits
  several sections a real turn adds (files, recall, recent work).

### Fixture, real Claude CLI 2.1.281, first model request of a fresh Chibi

Request recorded at the provider boundary (168,630 characters, about 42k
tokens, before any team, memory or user connectors):

| Component | Characters | Approx. tokens |
|---|---:|---:|
| Claude Code base system prompt | 27,246 | 6.8k |
| Atomic appended system prompt (empty team, no memory) | 12,817 | 3.2k |
| Claude Code built-in tools (23) | 73,287 | 18k |
| of which Bash 10.9k, Agent 6.5k, SendMessage 5.8k, Workflow 5.5k, ScheduleWakeup 5.0k, EnterPlanMode 4.3k, CronCreate 4.1k | | |
| Atomic `agents` MCP catalog (28 tools, `alwaysLoad`) | 40,646 | 10k |
| of which propose_routine 6.6k, propose_routine_action 6.0k, propose_team_setup 2.9k | | |
| Permission broker (`ogb`) | 646 | 0.2k |
| Ponytail SessionStart hook text (first message) | 14,472 | 3.6k |
| Ponytail resume hook text (first relaunch) | 5,387 | 1.3k |

The live 95k tokens add, on top of this: the real roster (29 bots) and
25 KB memory (about +9k), the Mochii and Nexus MCP servers, and, because
`features.claudeUserMcp` is on for the owner, the claude.ai connectors
(37 ever connected, including a second Mochii) as deferred tool names and
server instructions.

## 2. Turn-start latency by phase

New opt-in instrumentation: `OMB_TURN_TIMING=1` prints
`[omb-turn-timing] thread=... admitted= context= setup= dispatched= first-event= first-output=`.

Real Claude CLI with a recording endpoint (5 consecutive Chibi turns):

| Phase (ms since the POST) | Turn 1 | Turns 2-5 |
|---|---:|---:|
| admitted (sync checks, HTTP answered) | 11 | 4-5 |
| context (compaction check, replay selection) | 11 | 5-6 |
| setup (integrations, workspace, computer, checkpoint) | 23 | 5-6 |
| dispatched (CLI spawned) | 36 | 15-16 |
| first model request at the provider | 339 | 392-400 |

The harness itself is not the bottleneck. The ~370 ms between dispatch and
the first model request is a full Claude CLI start, and it happens on every
turn: a launch-counting wrapper recorded exactly one `claude` launch per
turn (4 turns, 4 launches, each with `--resume`). The reason is that the
per-turn capability tokens in the `agents` MCP server's environment are
part of the process's spawn key (`argsKey`), so the warm-session pool never
reuses a process. Everything the CLI connects at startup is therefore paid
per turn:

- 10 stdio MCP servers with a 1.5 s init, loaded from a Claude config
  without `--strict-mcp-config`: +2.0 s per launch (direct CLI, fixture).
- With `--setting-sources project` (what Atomic passes), user-scope stdio
  servers in `~/.claude.json` were not started at all (0 of 10), even with
  the "Also use my Claude Code MCP servers" switch on. That switch mainly
  brings in claude.ai connectors, which are reconnected on every relaunch.

Codex launches a fresh `codex app-server` per turn by design. Real codex
0.154 with a temporary `CODEX_HOME` holding two personal servers (2 s init):
turn/start to first model request 1,111 ms; with them switched off, 83 ms.
The owner's `~/.codex/config.toml` declares 15 (MCP_DOCKER, Neon,
computer-use, node_repl, open-design, railway, mochii, cyber-llm,
logic-pro, omi-memory, pax8, kimi-cu, nexus, nexus_mcp_server, atomic).

## 3. Engines, MCP servers and repeated instructions per turn

| Engine | Process per turn | MCP servers started per turn | Instructions per turn |
|---|---|---|---|
| Claude | New CLI every turn (`--resume`) | agents + ogb + custom (Mochii, Nexus via mcp-remote) + browser/computer when mounted; plus claude.ai connectors with `claudeUserMcp` | Before: full system prompt each launch, changed whenever memory, mentions, outstanding work, teammate availability or recent work changed. After: stable half only; changed volatile sections in the user turn |
| Codex | New app-server every turn | Before: harness + custom + all personal `config.toml` servers (15). After: harness + custom | Before: full prompt as developerInstructions, and a full copy injected into history on every change. After: stable half; volatile sections in the input |
| ACP (Hermes, Atomic Engine, Kimi, Gemini, Grok, Qwen, Cursor, Droid, custom) | Pooled process (5 launches for 6 turns, all at startup probes) | Passed on `session/load`, which now happens every turn (1 per turn in the bench) for the same token reason as Claude | Before: the whole system prompt prepended to every prompt and kept in history. After: once per session, on change, and every 10 turns (`OMB_ACP_INSTRUCTIONS_REFRESH_TURNS`) |

Codex also, per app-server start: `git ls-remote` for each git plugin
marketplace (verified with a git shim: ponytail and open-pstack; the
owner also has claude-plugins-official), skills from `~/.agents/skills`
injected into the bot's context (25 KB with the owner's skills), and the
login-shell snapshot.

## 4. Zip files

Synthetic archive: 5,000 random 10 KB files, 50,886,004 bytes.

| Step | Result |
|---|---|
| Desktop attach (Electron) | By host path, `<attached-file path=... />` in the message. No upload, copy, hash, extraction or scan |
| POST to first model request with the zip attached | 410 ms, identical to a plain message; the request carries the path only (no archive bytes) |
| `POST /api/files` with the zip | 413 in 1 ms (25 MB cap); a small zip gets 400 (archives are not an allowed document type) |
| Web client (no Electron path) | Zip cannot be attached |
| `unzip -l` / full extract on this Mac | 0.02 s / 0.73 s |

Atomic adds no zip-specific cost. What makes "open this zip" slower than
Hermes is the loop around it: every tool call the bot makes (list, extract,
read) is another model request over a 42k to 95k token context, each turn
relaunches the engine and its MCP connections, ACP sessions carried a new
copy of the full instructions per message, and in Ask mode each shell
command waits for an approval card (unchanged by design).

## 5. Fixes in this branch

Each is its own commit, with tests:

1. `perf(codex)`: switch off each personal `config.toml` MCP server
   (`-c mcp_servers.<name>.enabled=false`; `-c mcp_servers={}` merges and
   does not work) unless `features.codexUserMcp` is on. Harness mounts are
   never switched off; an organisation that restricts MCP keeps them off.
2. `perf(prompt)`: teammate availability leaves the roster for a volatile
   `team-status` section (only non-available teammates); `recent` becomes
   volatile.
3. `perf(claude)`: the appended system prompt is the stable half only;
   volatile sections go in the user turn as a `<system-reminder>`, in full
   the first time, afterwards only what changed (reset on compaction, new
   session, internal relaunch).
4. `perf(acp)`: instructions once per native session instead of on every
   prompt.
5. `perf(codex)`: developerInstructions carry the stable half; volatile
   sections ride the input.
6. `perf`: `OMB_TURN_TIMING=1` phase timing.
7. `perf`: `scripts/bench-turn-prompt.ts`.

Approval and security behavior is unchanged.

## 6. Recommended next changes (not implemented)

| Change | Expected gain | Why not here |
|---|---|---|
| Keep capability tokens out of the spawn keys (deliver them to the proxies through a per-thread 0600 file or the broker socket, keep per-turn generation revocation) so Claude reuses its process and ACP skips `session/load` | ~370 ms per turn in the fixture, seconds with connectors; warm MCP connections; no resume replay | Changes internal auth token transport |
| Turn off `claudeUserMcp` on the owner's machine, or make it per bot | Removes claude.ai connector reconnects and tool lists from every Chibi turn (a large share of the 95k first-call tokens) | Owner setting |
| Defer the admin half of the `agents` catalog (propose_routine, propose_routine_action, propose_team_setup: 15.5k chars) instead of `alwaysLoad` | ~4k tokens per model call | Needs a catalog-profile design and golden update |
| `--disallowedTools` for Claude built-ins Atomic replaces (CronCreate, CronDelete, CronList, ScheduleWakeup: 9.9k chars) | ~2.5k tokens per model call | Behavior choice per bot |
| Ponytail only for coding bots, not the orchestrator | 3.6k tokens per session plus 1.3k per relaunch | Product decision |
| Codex: one app-server per thread instead of per turn; skip marketplace auto-upgrade and host skill discovery for bots | Removes process start, 2-3 `git ls-remote`, shell snapshot and ~6k tokens of personal skills per turn | Larger driver change; needs Codex config keys verified |
| Pi driver: same once-per-session instructions as ACP | Same history growth fix | Low usage |
| Web client: stream archives through `/api/files` with a higher cap, and put an `unzip -l` manifest in the prompt | One fewer tool round trip per archive; zips usable from the browser | Feature work |
| Screen poller: capture only after a turn touches the screen | Fewer `docker exec` calls every 6 s during Local VM turns | UX tradeoff |

## Round 2

Branch `perf/round-2`, one commit per change. Same rules as round 1:
isolated fixtures only (temporary HOME, data directory and `CODEX_HOME`),
real CLIs pointed at a local recording endpoint, no model tokens spent.
"Before" is `origin/main` at `ef3c1aa4`.

Real Claude CLI 2.1.281, first model request of a fresh Chief turn
(recording endpoint, characters of the request JSON):

| | main | round 2 |
|---|---:|---:|
| `agents` tool definitions | 39,455 | 22,210 |
| Claude Code built-in tool definitions (23 -> 19 tools) | 71,908 | 62,285 |
| Messages, turn 1 / turn 2 | 17,171 / 22,807 | 10,733 / 10,948 |
| Whole request, turn 1 / turn 2 | 168,832 / 174,468 | 135,526 / 135,741 |

About 8.3k fewer input tokens on the first call of a Chief conversation
and 9.7k on the next launch (4 characters per token), on every model call
the turn makes.

| # | Change | Measured |
|---|---|---|
| 1 | `perf(agents)`: team setup, bot deletion, room management and the routine pair (18 KB) collapse into one `admin_tool` entry. Called with a tool name it returns that tool's full description and schema; called with arguments it runs it. The tools keep their wording, schemas, server checks and reviews, and stay callable by name. The deferred schemas are pinned in `agents-catalog-goldens/admin-tools.json` | `tools/list` -17,175 bytes in every non-external profile (direct+skills+shared 42,457 -> 25,282); real CLI: 39,455 -> 22,210 chars, about 4.3k tokens per call |
| 2 | `perf(claude)`: `--disallowedTools CronCreate,CronDelete,CronList,ScheduleWakeup` unless the instance sets its own `--tools`; configured denials are merged. A `-p` session ends with the turn, so those could never fire; routines are Atomic's | 9,623 chars, about 2.4k tokens per call. The fake CLI dump test pins the flag and that Bash, Read, Edit, Write, Agent, Skill, WebFetch and the harness MCP tools stay |
| 3 | `perf(claude)`: Ponytail only when `botTier(bot)` is `engineering`; the Settings switch still turns it off for everyone | Chief: messages -6.4k chars on the first turn, -11.9k on the next launch; engineering bots unchanged (e2e: engineering yes, writing no, Chief no, switch off no) |
| 4 | `perf(screen)`: the live screen poller's 6 s interval captures only after a screen-touching tool ran (or the turn is screen work, boxAgent); pokes and the final settled frame are unchanged | A 60 s turn that never touches the screen: 10 captures (20 `docker exec` on a Local VM) -> 0 |
| 5 | `perf(local-vm)`: no server timer polls the runtime outside a turn (process sampling of the live app while idle showed only a Kimi turn's `container-mcp` and Docker Desktop's own `docker stats`). The periodic docker load was the turn poller (4) and the Computer panel's Local VM preview, which posts every 3 s while a bot works and re-ran the full status check each time. It now reuses the ready status the frame capture keeps for 10 s; a status that is not ready is never kept, and a bot without a Local VM still never touches the runtime | Per preview poll on a ready VM: 12 runtime processes -> 2 (a full check is `which` x2-3, `info`, `image inspect`, `inspect`, three Cua probes and a readiness screenshot) |
| 6 | `perf(codex)`: unless `features.codexUserMcp` is on, a bot's app-server gets `-c features.plugins=false` and a `skills.config` entry switching each personal `SKILL.md` (~/.agents/skills, `$CODEX_HOME/skills`, not `.system`) off by path. Codex 0.155 has no narrower switch: marketplace entries have no auto-upgrade flag, `features.skip_host_skill_discovery` does not skip these roots, and `skills.include_instructions=false` would also drop the bundled skills. Sign-in is untouched | Real codex 0.155.1 with one Git marketplace and a copy of the owner's 113 personal skills: first request 59,790 -> 40,094 chars (about 4.9k tokens per call); `git ls-remote` per app-server start 1 -> 0 (the owner's config has three Git marketplaces) |
| 7 | `perf(attachments)`: for a person's own message, each standalone `<attached-file>` .zip (up to three) is followed in the provider text by `<zip-contents>`: entry count, uncompressed total, first 100 names with sizes, read from the central directory only (ZIP64 supported, no extraction). The stored message is unchanged; an unreadable path leaves the text alone | 5,050-entry, 52 MB archive: 0.6 ms median, +3,067 chars once; saves the listing tool call (one model request over the full context, plus an approval card in Ask mode) |

Not changed: how per-turn capability tokens are created, stored, validated
or delivered; approval and security behavior (admin tools still go through
the same harness routes and reviews; the `agents` and permission-broker
mounts keep their allow rules).

### Still recommended

- The capability-token spawn key (section 6) remains the largest per-turn
  cost on Claude and ACP; it needs the owner's decision on token transport.
- Ponytail's Settings copy still says "Claude bots"; the locale files were
  left alone so the translations stay in sync. Reword to "engineering
  Claude bots" in the next locale pass.
- `-c skills.config=[...]` replaces any `skills.config` list in the
  person's config.toml for the bot's app-server only; if the owner uses
  that list to switch bundled skills off, merge it in.
