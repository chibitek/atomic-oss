# Impeccable 4.7.0: Atomic review record

- Upstream: github.com/pbakaus/impeccable, Apache-2.0, maintainer Paul Bakaus.
- Pinned: npm `impeccable@4.7.0` (release tag `cli-v4.7.0`, commit
  aeeb3d8c30b5f95aeeb3e893b0f1a308af8fdb8f), engine packages
  `@impeccable/cli-<os>-<arch>@0.1.16`, every one pinned by integrity in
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

Read from the upstream repository at tag `cli-v4.7.0`:

| File | Event | What it runs |
| --- | --- | --- |
| `.claude/settings.local.json` (project) or `~/.claude/settings.json` (user) | PostToolUse on Edit, Write; Stop | `.claude/skills/impeccable/scripts/impeccable hook`. Runs even when the model's own command was denied, and the first run can download the engine into `~/.impeccable/bin`. |
| `.cursor/hooks.json` | preToolUse, 5 s | `.cursor/skills/impeccable/scripts/impeccable hook-before-edit`. Can deny a proposed write when the detector finds an issue. |
| `.codex/hooks.json` | PostToolUse on Edit, Write, apply_patch (5 s); Stop (30 s) | `.codex/skills/impeccable/scripts/impeccable hook` |
| `.github/hooks/impeccable.json` | postToolUse on edit, create, apply_patch, 5 s | `.github/skills/impeccable/scripts/impeccable hook`. Team-shared once committed to the default branch. |
| `.grok/hooks/impeccable.json` | PostToolUse on Edit, Write, MultiEdit (5 s); Stop (30 s) | `.grok/skills/impeccable/scripts/impeccable hook`. Needs hook trust. |
| `.gemini/settings.json` | session and completion hooks; BeforeTool rewrite of `build-phase` shell commands | Merged into existing settings, backup `settings.json.bak`. |

`impeccable install` also downloads a skill bundle from
`impeccable.style/api/download/bundle/universal`, which is outside the npm
version pin. That is one more reason Atomic does not run it.

## How each condition is enforced

| Condition | Where |
| --- | --- |
| Usage data off | `scrubbedEnv` sets `DO_NOT_TRACK=1`, `IMPECCABLE_NO_TELEMETRY=1`, `IMPECCABLE_NO_UPDATE_CHECK=1`; `ensureTelemetryOff` writes `"telemetry": false` and requires `telemetry status` to say off before any scan. |
| Pinned 4.7.0 | `checkLock` refuses any lock that does not pin 4.7.0 and engine 0.1.16 by integrity; `npm ci` installs only from that lock; the installed version is checked. |
| Per project, never global | Installed into `<Atomic data folder>/addons/impeccable/4.7.0` (or `ATOMIC_IMPECCABLE_DIR`). Never `-g`, never on PATH, never `npx`; `IMPECCABLE_HOME` is inside that folder so `~/.impeccable` is never used; the engine is run directly so the shim's download fallback never runs. |
| Hook files reviewed | Above. The runner refuses `install` and `hooks`, so none are written. |
| No live mode | `live` is refused everywhere, not only on client repos. |
| No OpenAI key | The child environment is an allowlist (`PATH`, locale, temp); every credential is dropped. |
| Never bypass Gatekeeper | No quarantine or Gatekeeper commands anywhere in the add-on (a test checks); a blocked engine stops the run with a message. |
| Detect first | `detect` is the only command the runner passes through. |
