# Connecting apps through the Marketplace

Every bot, on every engine, carries Atomic's connect rule
(`CONNECT_POLICY_PROMPT` in `server/system-prompt.ts`): when a person asks to
connect, integrate with or pull data from an app, the bot calls
`marketplace_search`, then `open_marketplace` for a listed connection. If no
listing matches, the bot may verify the vendor’s official HTTPS connector and
add it through authorized settings tools or computer controls when explicitly
asked. Optional token/header fields stay blank. Sign-in, organization restrictions,
bot access and approvals still apply. Without a verified official connector,
the bot offers the idea card and stops. It never offers to build the connection. `buildSystemPrompt` adds
the rule itself, after the soul and every other section, so no standing
instruction, skill or imported bot can drop it.

## Automated

```sh
pnpm exec vitest run server/connect-policy.e2e.test.ts server/marketplace-search.test.ts server/system-prompt.test.ts
```

`server/connect-policy.e2e.test.ts` starts a real server with the fake Claude
CLI, the fake Codex app server, a fake ACP agent, the fake pi CLI and a
loopback OpenAI-compatible provider. It proves:

- The rule reaches Claude (its system prompt file), Codex (the thread's
  developer instructions), ACP agents (the echoed prompt), pi (the prompt
  message) and OpenAI-compatible APIs (the `system` message).
- Chibi, a bot whose soul says to build integrations, an imported Hermes bot
  and the Private Bot on a personal account all get it, after the soul.
- `FAKE_CLAUDE_MODE=connect-policy` plays a model that follows the rule
  through the real agents proxy. "Connect my QuickBooks" leaves one
  `marketplace` card (`claude:quickbooks`, through the person's Claude
  account; no community server is ever offered) and a reply with no build
  plan. "Connect my Granola" points at the featured Granola server.
- "Connect to Zorblax CRM" leaves a `source: none` card that offers to send
  the request to Chibitek as an idea, and the reply says it isn't available
  in the Marketplace yet.
- `GET /api/marketplace/claude-connectors` lists the claude.ai connectors the
  fake CLI's `claude mcp list` reports (`FAKE_CLAUDE_MCP_LIST`).

## By hand, in an isolated fixture

```sh
FAKE_CLAUDE_MODE=connect-policy node --experimental-strip-types scripts/control-omb.ts launch
pnpm control:omb new-bot --name Mo --url http://127.0.0.1:PORT
pnpm control:omb send --bot ID --text "Connect my QuickBooks so you can read my P&L." --url http://127.0.0.1:PORT
pnpm control:omb wait --bot ID --timeout 60 --url http://127.0.0.1:PORT
pnpm control:omb messages --bot ID --limit 8 --url http://127.0.0.1:PORT
```

The transcript shows `mcp__agents__marketplace_search`,
`mcp__agents__open_marketplace`, a `marketplace` message and the short reply.
The Marketplace lists only official entries (Atomic's featured servers and
the vendors' connectors in the person's Claude account), so the search never
leaves the machine.

The card and the page it opens are checked in the headless renderer
([Chat UI, driven headlessly](chat-ui.md)):

```sh
node --experimental-strip-types scripts/control-omb.ts ui launch --mode connect-policy
pnpm control:omb ui type --ui $H --name "Message Pepper" --text "Connect my QuickBooks so you can read my P&L."
pnpm control:omb ui press --ui $H --keys Enter
pnpm control:omb ui wait-settle --ui $H --timeout 60
pnpm control:omb ui click --ui $H --name "Connect Intuit QuickBooks through Claude"
```

Settings opens on Marketplace with "QuickBooks" in the search, a "Best match"
section showing Intuit QuickBooks through the person's Claude account, the
"Recommended for your business" list, and the "Through your Claude account"
section with its switch.

Not covered: a real model's judgment. The fake proves the rule reaches every
engine and that the tools, card and page work; whether a given model obeys
the rule is a model-quality question.

## iPhone and iPad remote Marketplace

Settings groups Marketplace, bot modes and collaboration under the selected
computer's name. Marketplace cards and `chibi://marketplace?q=Slack` open that
same native screen. This iPhone remains a separate workspace.

The phone reads `/api/marketplace/catalog`, which projects the shared catalog
and only configured server names/on-off state. It never reads raw launch
arguments, URLs, environment variables or credential values. Narrow PATCH
routes accept a single boolean for Claude connections or one configured server.
They retain Administrator checks, organization policy, the shared mutation lock,
revocation checks and threat scanning. General configuration writes remain denied
by the companion proxy. Featured additions use the existing registry route.

Claude setup opens Claude's connector settings on the phone. Use the same
account as the computer. Enabled does not mean authenticated or verified; direct
server sign-in and custom/built-in account setup still require the computer.
Older desktops without the catalog route show a recoverable update message.

Regression checks:

- `pnpm exec vitest run server/remote-marketplace.test.ts server/connect-policy.e2e.test.ts companion/test/ios-routes.test.ts`
- `swift test --package-path ios --filter 'MessageAttachmentsTests|RemoteMarketplaceTests'`
- Build the iOS app with Xcode; verify Settings navigation and a chat link on a
  paired device, search Slack, toggle Claude connections and read the saved
  value back. Switch computers while loading and confirm no stale result or
  write appears in the newly selected workspace.
- Repeating an open-card request in a later turn must create a card near the
  new reply; duplicate tool calls within the same turn remain deduplicated.
