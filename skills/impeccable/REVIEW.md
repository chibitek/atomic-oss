# Impeccable 4.13.19: Atomic review record

- Upstream: github.com/pbakaus/impeccable, Apache-2.0, maintainer Paul Bakaus.
- Pinned: npm `impeccable@4.13.19` (release tags `cli-v4.13.19` and
  `skill-v4.13.19`, commit 6df22262fda8ad18dafced5b4f5ab5c77c5250e3), engine packages
  `@impeccable/cli-<os>-<arch>@0.1.54`, every one pinned by integrity in
  `runner/package-lock.json`. None has an install script.
- Approved by Erick Grau on 2026-10-21 with these conditions: usage data off,
  version pinned, install per project and never global, hook files reviewed,
  no live mode on client repos, no OpenAI key in its shell, never bypass
  Gatekeeper, start with the standalone `detect` CLI.
- Security scan (read-only, 2026-10-21): no postinstall, no curl-pipe-sh,
  binary download is SHA-256 checked, telemetry is on by default with
  documented opt-outs, the macOS engine is not code-signed or notarized.

## What Atomic runs

Only `scripts/detect.mjs`, which runs the engine's `detect` and
`telemetry status` commands. It never runs `impeccable install`, so it never
writes the agent hook files below. Those files are documented here because
the add-on review requires it and so nobody adds them by accident.

## Hook files `impeccable install` would write (not used by Atomic)

Read from the upstream repository at tag `cli-v4.13.19` (re-read on 2026-12-18; the 4.7.0 review read `cli-v4.7.0`):

| File | Event | What it runs |
| --- | --- | --- |
| `.claude/settings.json` (project) | SessionStart; PostToolUse on Edit, Write; Stop | `.claude/skills/impeccable/scripts/impeccable hook`. Runs even when the model's own command was denied, and the first run can download the engine into `~/.impeccable/bin`. |
| `.cursor/hooks.json` | postToolUse on Write, 5 s | `.cursor/skills/impeccable/scripts/impeccable hook` |
| `.codex/hooks.json` | PostToolUse on Edit, Write, apply_patch (5 s); Stop (30 s) | `.codex/skills/impeccable/scripts/impeccable hook` |
| `.github/hooks/impeccable.json` | postToolUse on edit, create, apply_patch, 5 s | `.github/skills/impeccable/scripts/impeccable hook`. Team-shared once committed to the default branch. |
| `.agents/hooks.json` (new since 4.7.0) | PostToolUse on write/edit tools (5 s); Stop (30 s) | `../.agent/skills/impeccable/scripts/impeccable hook` |
| `.gemini/settings.json` | session and completion hooks; BeforeTool rewrite of `build-phase` shell commands | Merged into existing settings, backup `settings.json.bak`. |

`impeccable install` also downloads a skill bundle from
`impeccable.style/api/download/bundle/universal`, which is outside the npm
version pin. That is one more reason Atomic does not run it.

## How each condition is enforced

| Condition | Where |
| --- | --- |
| Usage data off | `scrubbedEnv` sets `DO_NOT_TRACK=1`, `IMPECCABLE_NO_TELEMETRY=1`, `IMPECCABLE_NO_UPDATE_CHECK=1`; `ensureTelemetryOff` writes `"telemetry": false` and requires `telemetry status` to say off before any scan. |
| Pinned 4.13.19 | `checkLock` refuses any lock that does not pin 4.13.19 and engine 0.1.54 by integrity; `npm ci` installs only from that lock; the installed version is checked. |
| Per project, never global | Installed into `<Atomic data folder>/addons/impeccable/4.13.19` (or `ATOMIC_IMPECCABLE_DIR`). Never `-g`, never on PATH, never `npx`; `IMPECCABLE_HOME` is inside that folder so `~/.impeccable` is never used; the engine is run directly so the shim's download fallback never runs. |
| Hook files reviewed | Above. The runner refuses `install` and `hooks`, so none are written. |
| No live mode | `live` is refused everywhere, not only on client repos. |
| No OpenAI key | The child environment is an allowlist (`PATH`, locale, temp); every credential is dropped. |
| Never bypass Gatekeeper | No quarantine or Gatekeeper commands anywhere in the add-on (a test checks); a blocked engine stops the run with a message. |
| Detect first | `detect` is the only command the runner passes through. |

## Update to 4.13.19 (2026-12-18)

- Previous pin: 4.7.0 (`cli-v4.7.0`, aeeb3d8), engine 0.1.16.
- 4.13.19 is the newest `skill-v`/`cli-v` release (2026-12-16). npm tags it
  `beta` and its GitHub release is marked prerelease; npm `latest` is 4.13.16.
  It was chosen because Erick asked for the latest vetted upstream. Moving to
  4.13.16 instead is a one-line pin change if stable-only is preferred.
- License unchanged: Apache-2.0.
- No install scripts on `impeccable@4.13.19` or the five engine packages; all
  pinned by integrity in `runner/package-lock.json`.
- The npm shim (`cli/bin/cli.js`) now verifies cached engine downloads against
  `skill/scripts/engine-checksums.txt` and can copy the packaged engine into
  `~/.impeccable`. Atomic never runs the shim: the runner executes the engine
  binary from the pinned platform package directly.
- Engine 0.1.54 keeps `detect` and `telemetry status` compatible: `telemetry
  status` reports `telemetry: off` with `DO_NOT_TRACK=1`, and `detect --json`
  on a sample page returns the same findings as 0.1.16 (line numbers are now
  1-based). New read-only flags (`--changed`, `--sarif`, `--github`,
  `--list-rules`, `--element`) are not in the runner's allowlist.
- Hook files changed upstream (see the table above). Atomic still never runs
  `impeccable install`, so none are written.

## Update to 4.13.20 (2026-12-21, weekly bundled skills check)

- Previous pin: 4.13.19 (`skill-v4.13.19`, 6df2226), engine 0.1.54.
- New pin: npm `impeccable@4.13.20` (tags `cli-v4.13.20` / `skill-v4.13.20`,
  commit d2467a4db581015a38ace64c73ed188ce4e1fd00, released 2026-12-21), engine
  packages `@impeccable/cli-<os>-<arch>@0.1.55`. Still npm `beta` / GitHub
  prerelease, as 4.13.19 was; npm `latest` is still 4.13.16.
- The update check script reads GitHub's "latest" release, which for this
  repository is the engine release `engine-v0.1.55`, so it reported Impeccable
  as current. The skill and CLI releases were checked by hand.
- License unchanged: Apache-2.0.
- npm tarball diff 4.13.19 -> 4.13.20: only README files, `package.json`
  (version and engine pins) and `skill/scripts/engine-checksums.txt` changed.
  No preinstall, install or postinstall script on `impeccable@4.13.20` or the
  five engine packages; all pinned by integrity in `runner/package-lock.json`.
- Upstream repository changes are mostly sign-in/Pro/World Builder, MCP and
  browser-extension work, plus a new DeepSeek Harness hook bundle. Atomic never
  runs `impeccable install`, `hooks`, `live`, sign-in or MCP, so none of that
  runs here. The upstream skill text gained one line about
  `UPDATE_REQUIRED_FOR_WORLD_BUILDER`; Atomic ships its own detect-only
  `SKILL.md`, so that text is not bundled.
- Engine 0.1.55 `detect` adds a read-only `--gitlab` report flag, which is not
  in the runner's allowlist (the runner refuses it).
- Checked on Linux x64: `telemetry status` reports `telemetry: off
  (DO_NOT_TRACK is set)` on both 0.1.54 and 0.1.55, and `detect --json` on the
  same sample page returns identical findings (8) from both engines and from
  Atomic's runner installed from the new lock.
