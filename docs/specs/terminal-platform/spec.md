<!-- spec-to-ship: spec -->
# Spec: Terminal as a release platform (the `chibi` CLI)

## Objective

Make the terminal a first-class Atomic platform next to macOS, iOS, Windows, Linux and Android (Erick, 2026-10-24). Every Atomic release ships a matching `@chibitek/chibi` with the same version, and every feature a person can use in the app has a terminal command.

Today `chibi` (built by `scripts/build-npm-package.mjs`) starts and manages the server: `setup`, `start`, `pair`, `sessions`, `status`, `login`, `access`, `service`, `browser`, `fleet`. Chat, bots, tasks, review and model routing need the browser, and the npm package is packed and published by hand, so it falls behind every version.

One CLI covers every shell: it is a Node program, so the same commands run in zsh and bash on macOS and Linux, and in PowerShell and cmd on Windows. No separate PowerShell port.

## Tech stack

- TypeScript on Node, inside the existing CLI (`server/cli.ts`, entry `server/openmausbot.ts`).
- New commands call the same loopback API the desktop, the iPhone app and the MCP server use (`server/control-client.ts`), so no feature logic is duplicated.
- No new dependencies.

## Commands

- `pnpm typecheck`
- `pnpm lint`
- `pnpm test` (focused: `pnpm vitest run server/cli`)
- `pnpm spec:check docs/specs/terminal-platform/spec.md` and `.../plan.md`
- Manual: `node scripts/build-npm-package.mjs && cd release/npm && npm pack`, then run the packed `chibi` in zsh, bash and PowerShell against an isolated fixture server.

## Project structure

- `server/cli.ts`: new command groups `chat`, `bots`, `tasks`, `review`, `models`, `launch`, `completion`.
- `server/cli-commands/`: one small module per group, each a thin client of the loopback API.
- `shared/platform-parity.ts`: the table of app features and the terminal command that covers each one.
- `server/platform-parity.test.ts`: fails when a feature has no terminal entry.
- `scripts/release-npm.mjs`: publishes `@chibitek/chibi` at the app's version; called by the release flow.
- `docs/chibitek/terminal.md`: user-facing guide, including PowerShell.

## Code style

House style from `CONTRIBUTING.md`. Code first, not AI first: every command is plain code over the existing API; no new runtime LLM call.

## Testing strategy

- Unit: argument parsing for each new command group in `server/cli.test.ts`.
- Parity: `platform-parity.test.ts` lists every feature route the companion apps use (the same source as the companion allowlist test) and fails when one has no terminal command.
- Integration: each command group against a fixture server on a random port.
- Release: a dry run of `scripts/release-npm.mjs` checks the packed version equals `package.json`.
- Manual, recorded in the PR: one chat turn and one review in zsh, bash and PowerShell.

## Boundaries

- **Always:** reuse the loopback API; one version number across all platforms; run typecheck, lint and the full suite before each commit.
- **Ask first:** publishing to the public npm registry under `@chibitek` (the first publish); any change to how the CLI authenticates.
- **Never:** a second copy of feature logic in the CLI; a separate PowerShell implementation; mock data.

## Success criteria

- A release bumps and publishes `@chibitek/chibi` at the same version as the desktop apps.
- `chibi chat`, `chibi bots`, `chibi tasks`, `chibi review`, `chibi models` and `chibi launch` work in zsh, bash and PowerShell.
- `chibi completion zsh|bash|powershell` prints a working completion script.
- The parity test fails when a new app feature lands without a terminal command.

## Open questions

- Public npm or a private registry for `@chibitek/chibi`? Decides: Erick. Plan assumes public npm, since the README already says `npm install -g @chibitek/chibi`.
