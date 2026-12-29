<div align="center">

<img src="docs/brand/chibi-orchestrator.png" alt="Chibi, Atomic's orchestrator: a flying superhero dog in front of an atom" width="240">

# Atomic by chieOS

### Your AI team, in one chat app.

Talk to **Chibi**. Chibi runs the team.

![macOS](https://img.shields.io/badge/macOS-Apple%20silicon%20%C2%B7%20Intel-004F71?logo=apple&logoColor=white)
![Engines](https://img.shields.io/badge/engines-Claude%20%C2%B7%20Codex%20%C2%B7%20Grok%20%C2%B7%20Ollama-004F71)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-desktop-2B2E3A?logo=electron&logoColor=9FEAF9)
![License](https://img.shields.io/badge/license-Apache--2.0-00B398)

</div>

---

## What this is

Atomic is a desktop app, built by [Chibitek, Inc.](https://github.com/chibitek), where every contact in
your chat list is an AI bot with its own job, instructions, memory, skills, routines and computer. You
talk to **Chibi**, the orchestrator; Chibi plans the work, creates specialist bots when a job needs one,
delegates, follows up, and tells you what came back.

Bots run on the AI subscriptions you already pay for: the Claude, Codex, Grok, Ollama and other CLIs
signed in on your Mac. Pay-per-token API keys are the last resort, not the default.

This repository is the **local-first open-source edition**: a scrubbed snapshot of Chibitek's internal
Atomic repository, published without history. Chibitek's own hosted services (SSO, the Mochii and Nexus
tools, Team Rooms, the update feed) are removed or left unconfigured; everything here runs on your
machine with your own accounts. Cloud LLM providers are untouched.

See the [changelog](CHANGELOG.md) for what is new in this release.

## What works out of the box

- **Chibi runs the team.** Created on first launch, always the Chief of Staff. It delegates to
  specialists, hears when one finishes or stalls, and tells you what is needed and where to answer.
- **Subscriptions first.** Bots run on the engine CLIs already signed in on your Mac: Claude, Codex,
  Grok, Kimi, MiniMax, GLM, Qwen, or local models through Ollama.
- **Bots ask before they act.** Shell commands, file edits and questions arrive as cards to allow,
  deny or answer. Rooms group bots around a project; routines run on schedules or webhooks.
- **Claude Code can drive it.** Claude Code on the same Mac connects as an assistant through a scoped,
  revocable token that can never approve a card.
- **iPhone companion.** The app in [`ios/`](ios/) pairs with your Mac over the local network,
  Tailscale, a manual address or a six-digit code.
- **Spec to Ship and anti-slop tooling.** Workflow templates and validators (`pnpm spec:check`) and an
  offline writing checker (`pnpm copy:check`). See [`docs/chibitek/spec-to-ship.md`](docs/chibitek/spec-to-ship.md)
  and [`docs/chibitek/anti-slop.md`](docs/chibitek/anti-slop.md).

## Develop

Requirements: macOS, Node 24 or newer, pnpm 10 (`corepack enable`), and at least one engine CLI
signed in (for example `claude`).

```sh
pnpm install
pnpm dev:server    # harness server on 127.0.0.1:8799
pnpm dev           # app UI (Vite)
pnpm dev:desktop   # Electron shell; keep the two above running
```

Checks:

```sh
pnpm typecheck
pnpm exec vitest run
```

Packaging an unsigned local build: `pnpm package:mac` (outputs land in `release/`). Windows and Linux
packaging scripts exist (`package:win`, `package:linux`) but the published snapshot is tested on macOS.

## About this snapshot

- Published as a point-in-time export from the internal repository; history is not included and the
  snapshot is refreshed from upstream rather than rebased on outside commits.
- Identifiers that belong to Chibitek (service endpoints, OAuth client ids, infrastructure names) are
  scrubbed or blanked; the app treats the blanks as "not set up", the same as a fresh unconfigured build.
- Issues and pull requests are welcome. Changes to the licensing files and the cloud seam need
  maintainer review (see [`.github/CODEOWNERS`](.github/CODEOWNERS)).

## License

[Apache-2.0](LICENSE). Atomic is a modified version of
[OpenMausBot](https://github.com/milind-soni/OpenMausBot) by Milind Soni and contributors, and builds on
other open-source work; see [`NOTICE`](NOTICE) and [`LICENSING.md`](LICENSING.md) for attributions.
