# Add-ons on every engine

`server/addons.e2e.test.ts` launches an isolated fixture with
`launchVerificationServer`, the fake Claude CLI and a loopback
OpenAI-compatible provider, then drives turns with `runControlOmb`
(`send`, `wait`, `set-model`) and the fixture's own HTTP routes.

```sh
pnpm exec vitest run server/addons.e2e.test.ts
```

It proves, for the bundled Ponytail add-on:

- An Engineering-tier Claude bot gets exactly one `--plugin-dir` ending in
  `ponytail`, and its system prompt does not also carry the rules.
- An Engineering-tier bot on the OpenAI-compatible engine gets the rules in
  its `system` message exactly once, with no plugin folder.
- Writing-tier bots and Chibi get nothing while the bot is on Default.
- A bot set to Off gets nothing while the workspace switch is on.
- With `addons.ponytail` off, nothing reaches either engine, except a bot set
  to On, which gets the plugin (Claude) or the rules (API engine).
- `/api/config` reports `addons.ponytail.enabled`, and an invalid per-bot
  choice is refused with 400.

The fixture sets `OMB_ADDON_UPDATE_CHECKS=off`, so it never asks GitHub for
releases. The upstream release check and the review-issue planner are covered
by `server/addon-updates.test.ts` and `scripts/addon-updates.test.ts` with
stubbed responses. The Settings > Add-ons card and the bot's Model > Add-ons
choice are render-tested in `src/components/AddonsSettings.test.ts`; they are
not driven through the headless UI harness.

## RTK and the skill add-ons

`server/addons-bundled.e2e.test.ts` uses the same fixture with the fake
Claude CLI's approval knobs (`FAKE_CLAUDE_HOOKS=1`, `FAKE_CLAUDE_ASK=1`,
`FAKE_CLAUDE_EXEC=1`, `FAKE_CLAUDE_TOOL_LOG`): the fake runs matching
PreToolUse hooks, asks through `--permission-prompt-tool` exactly like the
real CLI, and runs the command the answer allows.

```sh
pnpm build:rtk   # the RTK test is skipped without the pinned build
pnpm exec vitest run server/addons-bundled.e2e.test.ts
```

It proves:

- A Claude bot at the default level asks about `git push origin main` and
  `ls -la` with exactly those commands on the card and in the decision log.
  The denied push never runs. The allowed listing runs as
  `'<data folder>/rtk/bin/rtk' ls -la`, and RTK's history lands in
  `<data folder>/rtk/`. No PreToolUse hook is registered at that level.

The same flow by hand, in an isolated fixture:

```sh
FAKE_CLAUDE_HOOKS=1 FAKE_CLAUDE_ASK=1 FAKE_CLAUDE_EXEC=1 \
FAKE_CLAUDE_TOOL_LOG=/tmp/tools.jsonl \
FAKE_CLAUDE_TOOL_CALLS='[{"name":"Bash","input":{"command":"git push origin main"}},{"name":"Bash","input":{"command":"git -C <a checkout> status"}}]' \
node --experimental-strip-types scripts/control-omb.ts launch
pnpm control:omb new-bot --name Builder --url <URL>
# per-bot On (control-omb has no add-on verb): PATCH /api/bots/<id> {"addons":{"rtk":"on"}}
pnpm control:omb send --bot <id> --text "push, then show git status" --url <URL>
pnpm control:omb wait --bot <id> --url <URL>        # needs-user
# answer each card: POST /api/bots/<id>/respond {"requestId":…,"behavior":"deny"|"allow","threadId":…}
```

Evidence from the 2026-09-29 run: the cards read `git push origin main`
(denied, never ran) and `git -C … status` (allowed); the tool log shows the
ask carried the original both times and the allowed one ran as
`'<data folder>/rtk/bin/rtk' git -C … status`, printing RTK's compact status;
`/api/decisions` recorded `card-shown`, `user-denied` and `user-approved`
rows with the original commands; `<data folder>/rtk/` held `history.db`.

Not covered by the harness: a Full-access Claude turn (it needs the desktop
app's consent), where the RTK PreToolUse hook applies. `server/rtk.test.ts`
runs that hook helper directly: it rewrites a Bash command, returns no
permission decision, and leaves alone any command a project or managed
Claude permission rule names. The UI design skills and the GitHub threat
review skill are covered by `server/skill-addons.test.ts` and
`server/addons.test.ts`; Settings > Add-ons by `src/components/AddonsSettings.test.ts`.

## Retired add-ons and update dates

Reticle is no longer listed, installed or mounted. `server/addons.test.ts`
checks an old enabled preference cannot mount it; `src/components/AddonsSettings.test.ts`
checks an older host cannot restore the card. Update tests cover valid, missing
and invalid release publication timestamps and retention while offline.
