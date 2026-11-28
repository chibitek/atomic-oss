# Subscription bots

One bot per AI subscription the person signs in to, pinned to that provider
(docs/chibitek/subscription-bots.md).

## Automated

```sh
pnpm exec vitest run server/subscription-bots.test.ts server/subscription-bots.e2e.test.ts \
  src/components/bot-settings/ClaudeConnectorsCard.test.ts electron/managed-prefs.test.mjs
```

`server/subscription-bots.e2e.test.ts` starts a real server with three fake
Claude accounts (two company, one personal) and a fake ACP agent placed first
on every tier's ladder. It proves creation on sign-in and the names, that
describing again never makes a second bot, that turns run on the bot's own
account, that picks of another engine (or the personal Claude account) are
refused, silent failover to the other company Claude account at turn start and
mid-turn, the stop line with code `subscription_resting` when both are resting
(while an ordinary bot takes the ACP agent), the personal bot's privacy, the
per-bot "Connected via Claude" list reaching the CLI's argv
(`--disallowedTools mcp__claude_ai_Gmail,mcp__filesystem`, no
`--strict-mcp-config`), the `SubscriptionBots` MDM key and deletion.

## By hand, in an isolated fixture

```sh
OMB_FIXTURE_SUBSCRIPTION_BOTS=1 node --experimental-strip-types scripts/control-omb.ts launch
pnpm control:omb bots --url http://127.0.0.1:PORT
```

The fixture turns subscription bots off (MDM `SubscriptionBots: off`) unless
`OMB_FIXTURE_SUBSCRIPTION_BOTS=1` is set, so other recipes keep their rosters.

The fixture's fake Claude account ("Verification fixture") gets a bot named
"Claude (Verification fixture)", title "Claude subscription", on that account.
Send it a message with `send` and `wait`; `GET /api/subscription-bots` reports
it `ready`, and `GET /api/bots/ID/claude-connectors` reports `engine: "claude"`.

With the same variable, `control-omb ui launch` shows it in the sidebar and the conversation header
with the Claude mark. The Access settings card and the notice above the
composer are covered by `src/components/bot-settings/ClaudeConnectorsCard.test.ts` and the typecheck; the
harness does not open bot settings.
