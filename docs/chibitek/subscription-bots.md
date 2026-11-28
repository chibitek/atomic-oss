# Subscription bots

Status: built for 0.1.126 (branch `subscription-bots`), asked for by Erick Grau on 2026-10-02.

When a person signs in to an AI subscription, Atomic makes one bot for that account. The bot runs
only on that provider's own engine and that account, never the Atomic Engine and never another
provider. Chibi stays the locked Chief of Staff and Primary Bot; company subscription bots are
teammates Chibi can delegate to.

Code: `shared/subscription-bots.ts` (providers, names, sentences), `server/subscription-bots.ts`
(pure rules, unit tested), `server/routes/subscription-bots.ts` (routes), wired in `server/index.ts`.

## Which accounts get a bot

| Provider | Engines (drivers) | Models the bot may use |
| --- | --- | --- |
| Claude | `claudeAgent` (Claude Code) | everything the Claude account offers (Fable, Opus, Sonnet, Haiku) |
| ChatGPT | `codex` | everything the ChatGPT account offers |
| Gemini | `antigravityAgent`, `geminiAgent` | Gemini and Gemma models only (Antigravity also serves Claude and GPT models, which this bot never uses) |
| Grok | `grokAgent` | everything the Grok account offers |
| Kimi | `kimiAgent` | everything the Kimi account offers |
| Qwen | `qwenAgent` | everything the Qwen account offers |
| Cursor | `cursorAgent` | everything the Cursor plan offers |
| Muse Code (Meta) | `museCode` | everything the Muse Code plan offers (Muse Wonder, Muse Spark) |
| Mistral | `vibeAgent` (Mistral Vibe, `vibe-acp`) | everything Vibe offers (Mistral's own models; Medium 3.5 by default) |
| MiniMax | `minimax`, only an engine added as a MiniMax M Plan account (an `sk-cp-` plan key) | every MiniMax model the plan offers (M3.1 Flash, M3, M2.7) |
| Z.ai GLM | `hermesAgent` whose Z.ai key is on the GLM Coding Plan endpoint (`zai-coding-plan` host) | every `zai:` model Hermes lists for the plan (GLM 5.3, GLM 5.3 Flash) |
| Nous Research | `hermesAgent` signed in to Nous Portal | every model Nous Portal serves on the account (`nous:` ids, whoever made the model, such as `nous:moonshotai/kimi-k3`); Hermes' other providers (`kimi-coding:`, `openrouter:`) and its `hermes-default` sentinel are never used |

An account gets a bot when its engine reports it signed in (`snapshot.authenticated === true`).
Hermes counts as a Nous Research account while it lists models from Nous Portal (`subscriptionProviderForEngine`):
the `nous:` ACP ids from `hermes acp`, a `config.yaml` default whose provider is `nous`, or a Nous
login in Hermes' own auth store (`<HERMES_HOME>/auth.json`, read-only; `hermes auth add nous`),
whichever provider is the Hermes default. Any Nous Portal model qualifies, not only Hermes-family
ones (Erick, 2026-10-23). The bot starts on the Hermes default in its `nous:<model>` form when that
default's provider is `nous` (Kimi through Nous is `nous:moonshotai/kimi-k3`), else on Nous
Portal's first model, and its model picker lists only `nous:` models. On a failover ladder a Nous
model is a subscription rung. Settings > AI & accounts > Subscriptions
has a Nous Research card for it: sign in through Hermes Agent's own `hermes setup`, Company or
Personal, Rename, and a link to Nous Portal. Its logo is the Hermes Agent mark the app already
ships (`HermesMark.tsx`); the phone shows an "N" monogram until an iOS asset is added.
Meta Muse Code (2026-10-23): Meta ties the Muse Code plan to the credential the Muse Code CLI connects
when the person signs in, and allows it for Muse Code only (dev.meta.ai/docs/muse-code/subscriptions).
So Atomic runs the `muse` CLI itself (`server/drivers/muse-code.ts`, driven over Meta's own Muse
Session Protocol with `@muse-code/sdk`; Muse Code has no ACP), never reads or reuses that
credential, and never touches muse.ai, Meta's consumer app. Settings > AI & accounts >
Subscriptions has a Meta Muse Code card: install Muse Code with Meta's installer, **Sign in with
Meta** (Muse Code's own device-code sign-in: a page on auth.meta.com and a code, shown in the app
and openable on the phone), Company or Personal, Rename, and a link to the plans. Signing in makes
a "Muse Code" bot; its models are the account's own `model/list`, starting on Muse Wonder 1.0 at
medium effort. A Muse Code engine given a `META_API_KEY` is pay-per-use, like a Claude engine on a
key. The pay-per-use Meta Muse API key (API keys tab) is a different account and gets no bot.
Atomic runs Muse Code with Meta's Contributor mode off, so Meta does not train on company or
client work. Its bot wears the Meta symbol from Meta's own brand kit, the same mark as the Meta Muse API key (provider-logos.md).

Not included, on purpose:

- API keys (Anthropic API, OpenAI API, xAI API, Mistral): pay per use, not a subscription a person
  signs in to. A Claude engine signed in with an API key is skipped too.
- Plans that serve many companies' models (Ollama Cloud, OpenCode Go, the Qwen Coding Plan key) and
  harnesses with no model of their own (Droid, pi, and Hermes on OpenRouter or another key): there
  is no one company to limit to.
- Local models (Ollama, LM Studio, Apple Intelligence): no account, and every bot can already use
  them when the person allows it.
- The Atomic Engine and the company connection (the Chibitek gateway): Atomic's own routing.

## Making the bots

`reconcileSubscriptionBots` runs after every engine describe (`noteEngineSignIns`), so a sign-in in
the setup wizard or Settings > AI & accounts shows its bot within moments. It also runs for accounts
that were already signed in when this version first starts.

- **Once per account.** config.json `subscriptionBots.made` maps `instanceId:owner` to the bot made
  for it. Signing in again, a restart or another describe never makes a second one. A bot the
  person deleted is not made again (removing the account in Settings and adding it back makes a new
  instance, and so a new bot).
- **Names** (`subscriptionBotName`):
  1. The person named the account ("Claude Work"): "Claude (Work)".
  2. A Personal account: "Claude (Personal)".
  3. A company account beside another account of the same provider: the organisation Claude
     reports, else the company in the account's email domain ("Claude (Chibitek)"), else
     "Claude (Company)".
  4. Otherwise the brand alone: "Claude", "ChatGPT", "Gemini".
  A clash with another bot's name adds the account's email, then a number. Never "Chibi".
- **Icon.** The provider's mark, until the person picks a picture or a mascot.
- **Model.** The provider's latest flagship at medium effort when the account offers it
  (`shared/frontier-model-defaults.ts`, see [`ios-frontier-models.md`](ios-frontier-models.md)),
  else the best the account offers for the bot's tier (`bestProviderModel`: the tier's class, else
  the class below, then above, in ladder order), not pinned. A failover that needs a given class
  still uses the ladder. A person may pick any model the account offers; the model picker shows
  only that account.
- **Owner.** A Company account makes a company bot. A Personal account makes a bot with
  `personal: true`, under every Private Bot rule (docs/chibitek/team-room-and-personal-bot.md):
  personal Nexus scope, no company connections or connected apps, outside every team and room, off
  Chibi's roster, no delegation either way, usage booked as personal, hidden while MDM
  `PersonalBot: disabled`. These bots do not count as "the" Private Bot, which can still be made.
- **The person's controls.** Rename, hide or delete like any bot. `subscription` itself is set only by
  Atomic: `POST /api/bots` and `PATCH /api/bots/:id` refuse it.
- **An account's owner changes.** The old bot stays with its conversations, on its old side, and
  shows "moved"; Atomic makes a bot for the account on its new side. No conversation crosses the
  personal line.
- **Signed out.** The bot stays and its conversation shows "signed out" with Reconnect (Settings >
  AI & accounts). Atomic never deletes it.

## Engine pinning

Every engine-selection point reads one refusal (`engineTierRefusal`, skip reason `provider`):
`providerAllows` accepts only the bot's provider's own engine, on a subscription account (never a
key, the gateway or the Atomic Engine), on the same side of the personal line, and only that
provider's own models. Manual picks (`PATCH /api/bots/:id`, `/model`, thread switches) are refused
with "Claude (Company) runs only on your Claude account." `startTurn` refuses anything else as a
last gate.

Turns are placed by `subscriptionPlacement`, not the Atomic ladder: the bot's own account first,
then the provider's other accounts on the same side, each on the best model for the job (or the
model the person chose, when that account offers it).

## Failover: the exception to "silent failover across subscriptions"

Atomic's prime directive is silent failover across every subscription the person has
(docs/chibitek/engine-tiers.md, "Automatic failover"). Subscription bots are pinned to a provider by
design, so they are the one exception:

1. When the account rests or is rate-limited (at turn start or mid-turn), the turn moves silently
   to another account of the **same provider** and the **same ownership class** (company with
   company, personal with personal; the Private Bot's rules apply). No chip, no notice.
2. When none is free, the turn stops with one line, for example "Claude (Company) is resting until
   3:00 PM. It only uses Claude, so you can wait or hand this to Chibi." (code
   `subscription_resting`). Above the composer, a company bot shows the same state with **Hand to
   Chibi**, which sends the person's last request to Chibi as a new message. A personal bot shows no
   Chibi button: its conversations never go to company bots.
3. It never fails over to another provider, the Atomic Engine, a pay-per-use key or a local model.
   It never opens the pay-per-use notice.

## Tools

- **Claude: "Connected via Claude".** A Claude subscription bot starts with `claudeConnectors: true`:
  its turns run without `--strict-mcp-config`, so the CLI loads the claude.ai connectors of that
  account. Each bot's Access settings list them (`GET /api/bots/:id/claude-connectors`, read from the
  engine's own `claude mcp list`, #165) with a "Connected via Claude" badge and an On/Off per bot
  (`claudeConnectorsOff`, passed to the CLI as `--disallowedTools mcp__claude_ai_<Name>`). Any
  Claude bot can turn them on for itself; the app-wide "Also use my Claude Code MCP servers" switch
  turns them on for every Claude bot. When only the bot has them on, this Mac's own Claude Code
  servers from the same listing are kept off it, and a turn before the first listing runs without
  either. Bots on another engine show none, with a note.
- Other providers use their own native connectors where the CLI has them.
- Marketplace and Atomic tools keep the connect policy (docs/verification/connect-policy.md).

## MDM

`SubscriptionBots`: `auto` (default) or `off`. Off: Atomic makes no new subscription bots; bots
already made stay. Read by the server with the other keys (`electron/managed-prefs.mjs`), at launch,
every five minutes and whenever Settings opens the Private Bot page.

## Routes

- `GET /api/subscription-bots`: every subscription bot and its account's state (`ready`, `resting`
  with `until`, `signed-out`, `moved`, `removed`), plus `auto` and `managed`.
- `GET /api/bots/:id/claude-connectors` (`?fresh=1` lists again) and `PUT` `{ enabled?, off? }`.

Admin scope; a bot's capability token is refused.

## Tests

- `server/subscription-bots.test.ts`: eligibility, naming, idempotency, owner moves, MDM-free
  planning, provider pinning, Gemini's model filter, model choice, stop lines, privacy rules, the
  connector rule names and the `claude mcp list` parse.
- `server/subscription-bots.e2e.test.ts`: a real server with three fake Claude accounts (two company,
  one personal) and a fake ACP agent first on every ladder. Creation and names, idempotency, a turn
  on its own account, refused picks, silent failover at turn start and mid-turn to the other company
  account, the stop line with nothing free (while an ordinary bot takes the ACP agent), the personal
  bot's privacy, the per-bot connector list reaching the CLI's argv, the MDM key and deletion.
- `electron/managed-prefs.test.mjs`: the `SubscriptionBots` key.

## Mistral Vibe, MiniMax M Plan and Z.ai GLM Coding Plan (2026-10-23)

Erick asked for the four "Not available yet" cards; the decision for each, with sources, is in
[`subscription-plans-2026-10-23.md`](subscription-plans-2026-10-23.md).

- **Mistral Vibe** (Le Chat Pro and Team are now Vibe Pro and Team): Atomic runs Mistral's own
  `vibe-acp` (`server/drivers/acp/vibe.ts`) and signs in with Vibe's delegated browser sign-in
  (`server/drivers/vibe-login.ts`): a Mistral page to open, then Vibe stores the plan's key itself.
  Signed in is Vibe's own `_auth/status`. A Mistral API key is never passed to Vibe, so turns draw on
  the plan, not on a pay-per-use key. One Vibe account per computer for now (Vibe keeps its key in
  the OS keychain under one name). Its bot is "Mistral" and wears Mistral's M.
- **MiniMax M Plan**: a plan key (`sk-cp-`) added on the MiniMax card runs the MiniMax engine
  (`minimax` driver) as a subscription account (`minimaxPlan`). The same engine on a pay-per-use key
  gets no bot (`planOnly`).
- **Z.ai GLM Coding Plan**: Z.ai allows the plan only in the tools it lists, and Atomic's own engines
  are not on that list. Hermes Agent is, so the plan key goes into Hermes (`hermes setup`, Z.AI /
  GLM). When Hermes' Z.ai endpoint is the plan's `/api/coding/paas/v4` (`GLM_BASE_URL`, or Hermes'
  own probe cached in `auth.json`), Atomic lists its `zai:` models under the `zai-coding-plan` host,
  bills them as a flat plan and makes a "Z.ai GLM" bot limited to them. A Hermes signed in to Nous
  Portal as well makes the Nous Research bot only (one bot per engine).
