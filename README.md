<div align="center">

<img src="docs/brand/chibi-orchestrator.png" alt="Chibi, Atomic's orchestrator: a flying superhero dog in front of an atom" width="240">

# Atomic

### Chibitek's AI team, in one chat app.

Talk to **Chibi**. Chibi runs the team.

![macOS](https://img.shields.io/badge/macOS-Apple%20silicon%20%C2%B7%20Intel-004F71?logo=apple&logoColor=white)
![Signed](https://img.shields.io/badge/signed%20%26%20notarized-auto--updating-00B398)
![Engines](https://img.shields.io/badge/engines-Atomic%20%C2%B7%20Claude%20%C2%B7%20Codex%20%C2%B7%20Grok%20%C2%B7%20Ollama-004F71)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-desktop-2B2E3A?logo=electron&logoColor=9FEAF9)
![Internal](https://img.shields.io/badge/Chibitek-internal%20only-F1E6B2)

<sub>Private to Chibitek. Not distributed outside the company.</sub>

</div>

---

## Why Atomic

One assistant in one box is the wrong shape for real work. Atomic is a messaging app where every contact
is an AI bot with its own job, instructions, memory, skills, routines and computer. You talk to **Chibi**,
the orchestrator, and Chibi hands the work to the right specialist, follows up, and tells you what came back.

It is the Grok Bot experience on your own Mac, built to spend the tokens already included in your
subscriptions first and pay-per-token models last.

<table>
<tr>
<td width="50%" valign="top">

### Chibi runs the team

Chibi is created automatically on first install and cannot be removed: it is always General's Chief of
Staff. Chibi plans the work, creates specialist bots when a job needs one, and delegates. When a teammate
finishes, fails, or stops to wait for your approval, Chibi hears about it at once and tells you what is
needed and where to answer.

</td>
<td width="50%" valign="top">

### Subscriptions first

Bots run on the Claude, Codex, Grok and other CLIs already signed in on your Mac. New bots start on a
subscription engine suited to their job. Ollama is the default for key-based models, and team keys go
through the Chibitek Gateway with per-person budgets.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Bring your Grok Bot team

Templates, Import moves a whole Grok Bot fleet across: bots, skills, routines, memory and, if you want,
conversation history. Secrets become `${ENV}` placeholders, routines arrive paused, and the Chief of
Staff merges into Chibi. Importing twice adds nothing.

</td>
<td width="50%" valign="top">

### Every bot knows your ICM

Atomic finds your existing ICM workspace and every bot on every engine reads it, so the whole team
works from the same context. It never creates over, rewrites or restructures an ICM you already have.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Mochii and Nexus built in

Every bot gets the Mochii and Nexus tools, signed in once through Stiki. Apps are connected in Nexus,
so one connection covers the whole team.

</td>
<td width="50%" valign="top">

### Bots ask before they act

Shell commands, file edits and questions arrive as cards to allow, deny or answer. Rooms group bots
around a project, and routines run on schedules or webhooks.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Claude Code can drive it

Claude Code on the same Mac connects as an assistant: it lists the team, starts threads with Chibi
and waits for replies, through a scoped, revocable token that can never approve a card.

</td>
<td width="50%" valign="top">

### Atomic on your iPhone

The companion app in [`ios/`](ios/) pairs with your Mac over the office network, Tailscale, a manual
address or a six-digit code, so the team goes where you go.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Spec to Ship

Work moves Spec → Plan → Build → Test → Review → (optional Simplify) → Ship,
with first-hour production checks after ship. It comes with templates and
validators (`pnpm spec:check`), an approval gate that ignores hedged replies,
a five-axis review and a GO/NO-GO record that always needs a rollback plan.
Adapted from Addy Osmani's agent-skills (24 skills plus a router). See
[`docs/chibitek/spec-to-ship.md`](docs/chibitek/spec-to-ship.md).

</td>
<td width="50%" valign="top">

### Anti-slop writing

An offline checker (`pnpm copy:check`) flags stock words, stock sentence
shapes, unsourced number claims and every em dash, and CI fails on them. An
optional, off-by-default rewrite pass uses a model from a different provider
family and refuses client, PII and PHI text. A person still reads the copy
before it goes out. See [`docs/chibitek/anti-slop.md`](docs/chibitek/anti-slop.md).

</td>
</tr>
</table>

## How the team works

```mermaid
flowchart LR
    you(["You"]) -->|ask| chibi["Chibi<br/>orchestrator"]
    chibi -->|delegate| claude["Claude bot"]
    chibi -->|delegate| codex["Codex bot"]
    chibi -->|delegate| grok["Grok bot"]
    chibi -->|create when needed| new["New specialist"]
    claude & codex & grok & new -->|result, or waiting on you| chibi
    chibi -->|outcome and what is needed| you
    subgraph shared["Shared by every bot"]
        icm[("ICM")]
        mochii[("Mochii")]
        nexus[("Nexus")]
    end
    claude & codex & grok & new -.-> shared
```

## Engines

| Engine | How it is paid | Good for |
|---|---|---|
| **Atomic Engine** (our Hermes fork) | Your choice of model | Chibi, orchestration |
| **Claude** | Your Claude subscription | Writing, coding, general work |
| **Codex** | Your ChatGPT subscription | Coding |
| **Grok** | Your Grok subscription | Research, news, trends |
| Kimi, MiniMax, GLM, Qwen, Ollama Cloud | Subscription or Ollama | Everything else |
| Chibitek Gateway, API keys | Per token, with hard budgets | Last resort only |

## Install and update

Atomic ships as a signed, notarized macOS app. Installed copies update themselves from Chibitek's
private update feed, and the running version shows at the bottom left of the sidebar. Ask the
development team for the installer if you do not have Atomic yet.

<details>
<summary><b>Publishing a release</b> (development team)</summary>

From a clean checkout of `main`:

```sh
CI=true pnpm install --frozen-lockfile
pnpm release:mac        # internal testers (Early updates) only
pnpm release:promote    # after testing: the same files to everyone
```

`release:mac` builds, notarizes, uploads to the update feed's internal ring and tags
`atomic-internal-vX.Y.Z`; `release:promote` makes that build stable without rebuilding and tags
`atomic-vX.Y.Z`. Signing, notary and upload keys come from 1Password. Installers land in `release/`.
See the release section of `docs/chibitek/README.md`.

</details>

## Develop

Requirements: macOS, Node 26 (`PATH=/opt/homebrew/bin:$PATH`), pnpm, and at least one engine CLI signed in.

```sh
pnpm install
pnpm dev:server    # harness server on 127.0.0.1:8799
pnpm dev           # app UI
pnpm dev:desktop   # Electron shell; keep the two above running
pnpm typecheck && pnpm test
```

Data lives in `~/.atomic-app`. Work on a branch in its own git worktree, open a pull request against
`main`, and keep `Dev_Erick` in sync with `main` after merging.

**LOCK 2026-10-07: code first, not AI first.** Build features with deterministic code (settings,
defaults, routing, shortcuts, checks, parsing and integrations are plain code with tests). Use AI to
write that code, and call an LLM at runtime only when code cannot produce the same output; every new
runtime LLM call needs a one-line reason in its pull request. Full text:
[`docs/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md`](docs/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md).

## Under the hood

```mermaid
flowchart LR
    subgraph app ["Atomic app (Electron + React)"]
        UI["Chat UI, pinned bots,<br/>approvals, settings"]
    end
    subgraph server ["Harness server (127.0.0.1:8799)"]
        REG["Engine drivers"] --> BUS["Event stream"]
        BROKER["Permission broker"]
    end
    subgraph engines ["Engines on your Mac"]
        AE["Atomic Engine"]
        CL["claude"]
        CX["codex"]
        GR["grok"]
    end
    phone["iPhone companion"] -. paired .-> server
    UI -- "HTTP commands" --> server
    BUS -- "one live stream" --> UI
    REG --> AE & CL & CX & GR
    AE & CL & CX & GR -- "approval requests" --> BROKER
    server -- "Stiki sign-in" --> MCP[("Mochii, Nexus")]
    server -- "key-based models" --> GW[("Chibitek Gateway")]
```

| Part | Where |
|---|---|
| Desktop app | this repo: `src/`, `electron/` |
| Harness server and engine drivers | `server/` |
| iPhone companion | `ios/` |
| Atomic Engine (Hermes fork) | [chibitek/atomic-engine](https://github.com/chibitek/atomic-engine) |
| Gateway | chibitek-gateway on Railway (LiteLLM) |

## Documentation

- [Atomic guide](docs/chibitek/README.md): what changed from upstream, the Grok Bot import, engines,
  outbound connections and auto-update
- [What runs where](docs/where-things-run.md): what stays on your computer, what Atomic
  contacts, and which accounts each part needs (no Chibitek account is needed to open it)
- [Default team](docs/chibitek/atomic-team.md)
- [Always-on server plan](docs/chibitek/always-on-server.md)
- [iPhone plan](docs/chibitek/iphone-native-plan.md)
- [Test script](docs/chibitek/test-script.md)
- [Spec to Ship](docs/chibitek/spec-to-ship.md): Spec → Plan → Build → Test →
  Review → (optional Simplify) → Ship with first-hour production checks, plus
  templates, validators and the approval gate
- [Anti-slop writing](docs/chibitek/anti-slop.md): the offline copy checker, the
  CI copy gate and the optional cross-model rewrite pass

## License and attribution

Atomic is a modified version of [OpenMausBot](https://github.com/milind-soni/OpenMausBot) by Milind Soni
and contributors, used under the [Apache License 2.0](LICENSE). Atomic Engine is a modified version of
Hermes Agent by Nous Research, used under the MIT License. Third-party notices are in [NOTICE](NOTICE)
and [`third_party/`](third_party/).

Spec to Ship is adapted from [agent-skills](https://github.com/addyosmani/agent-skills) by Addy Osmani
(24 skills plus a router skill, MIT License). The anti-slop word and phrase lists build on
[SlopMonster](https://github.com/ItsssssJack/SlopMonster) by Jack Roberts (MIT License). Both are
rewritten in Chibitek's own code; see [NOTICE](NOTICE).

Atomic is not affiliated with or endorsed by the OpenMausBot author or xAI. "Grok" is a trademark of its
respective owner.

<div align="center">
<br>
<img src="public/chibitek-logo.png" alt="Chibitek" width="140">
</div>