# Engine tiers and automatic failover

Status: approved concept, 2026-09-25 (revised 2026-10-02: every bot falls to the next subscription in any class before a key, quota sent as a 429 is a usage limit, silent probes of resting engines; revised 2026-09-25: silent failover, graded model levels, subscriptions first and API keys as the automatic last resort; revised again the same day: the four levels became the model classes Mezcal, Plata, Reposado and Añejo, graded from Artificial Analysis). Step 1 merged (tiers, ladders, per-turn choice, rebalance; see "Step 1 as built"). Step 2 merged (silent failover; see "Step 2 as built"). Step 3 built on `feat/model-classes` (classes, generated ladders, class chip; see "Step 3 as built"). Step 4 not started.
Owner: Erick Grau. Applies to Atomic (chibitek/atomic).

## Why

The model should matter less than the harness. A bot is defined by its job, its instructions, its
skills, its memory and its tools. The engine underneath it should be chosen by Atomic for that job,
at the lowest cost that does the job well, and swapped automatically when an engine is unavailable
or out of tokens.

## Where things stood (2026-09-25)

- 26 of 29 bots ran on Claude Sonnet, including Chibi and the bots named Codex and Grok. The Grok
  Bot import only routed research bots to Grok and coding bots to Claude or Codex; everything else
  landed on the first engine in the order, which was Claude.
- About ten subscription engines were signed in on Erick's Mac: Atomic Engine, Claude, Codex, Grok,
  Kimi, Cursor, Antigravity (Gemini), OpenCode, Qwen and Hermes. Mistral bills per token.
- There was no cross-engine failover. `server/drivers/retry.ts` launched a turn up to three times
  (the first try and two retries) on transient errors (rate limit, overload, 5xx, reset). A
  usage-limit or quota error is classified terminal: the turn fails and a person must switch the
  bot's engine by hand.

## The concept

### Tiers

Every bot has a **tier** that describes its job. A tier owns an ordered **ladder** of engines:
subscription engines first, the cheapest one that does the job well first. The harness picks the
engine at the start of each turn by walking the ladder and skipping engines that are signed out,
unavailable, refused by policy, or resting after hitting a limit.

A bot can still be **pinned** to an exact engine and model. A pin overrides the ladder. It is a
preference, not a reason to fail the person's turn: when the pinned engine is resting or signed out,
that turn runs on the next subscription the person has (its own class first, then any other) and
the pin stays (see "Step 2 as built" and "Every bot falls to the next subscription").

Starting tiers and ladders:

| Tier | Bots (examples) | Ladder |
|---|---|---|
| Orchestrator | Chibi | Atomic Engine (Auto), Claude, Codex |
| Engineering | Claude, Codex, Engineering, Superdoer | Atomic Engine (Auto), Claude, Codex, Cursor, Kimi |
| Research | Grok, Research, Ctrl+Alt+PR Research, LinkedIn Desk | Atomic Engine (Auto), Grok, Gemini, Kimi |
| Writing and operations | Executive Assistant, CFO, COO, CIO, Content Creator, briefings, recaps | Atomic Engine (Auto), Gemini, Kimi, Codex, Claude |
| Routine and watches | T3 Board, Enforcer, Security, Live, Drive Upload Helper | Atomic Engine (Auto), Qwen (local), Kimi, Gemini |

Rules:

- **The person is never bothered** while anything they have set up in Atomic can still do the work.
  Every ladder is ordered in two bands: **subscriptions first** (across all providers, the required
  class first, then every other class), then **API keys last** (the Chibitek Gateway, provider API
  keys, metered billing). API keys are used automatically once every subscription the person has is
  resting or unavailable; no confirmation is asked. Spend on them stays within the person's
  gateway budget, and a key that hits its budget rests like an engine out of tokens.
- Ollama Cloud is used through a key but is a flat plan: it is in the subscription band (see
  "Billing as built"). OpenRouter is not suggested.
- Within the subscription band the order is the ladder's own, always within the required model
  class. A generated ladder spreads the work across every subscription the person has (see
  "Generated ladders use every subscription"); Ollama Cloud, when no rung names it, comes after the
  rungs. (Until 2026-10-23 the Claude, ChatGPT, Grok and Cursor subscriptions always came first,
  then Ollama Cloud, then the other flat plans.)
- A new bot gets a tier from its name, title and instructions (the existing `engineIntent`
  heuristic, extended to five tiers). Chibi is always Orchestrator.

### Model classes

Engines are not ranked by hand. Every model Atomic can run is in one of four **classes**, graded
from public, regularly refreshed benchmark data, so a failover always lands on a model that is as
good. Best first:

| Class | Where it sits | Examples (2026-09-25) |
|---|---|---|
| **Mezcal** | the top frontier | GPT-6 Astra, Claude Fable 5.1, Claude Opus 5.5 |
| **Plata** | Opus level | Claude Opus 5, Grok 4.7, Qwen3.8 Max (0902) |
| **Reposado** | Sonnet level | GPT-6 Sol, Gemini 3.8 Flash, Kimi K3 |
| **Añejo** | Haiku level, and local models | Claude Sonnet 5, Claude Haiku 4.5, any local Ollama model |

The names are the ids: the same string (tilde included) in code, the API, config files and every
locale, never translated. They replace step 3's first draft, levels L1 to L4, and older values
still read: L1 is Mezcal, L2 Plata, L3 Reposado, L4 Añejo (a config ladder's `level`, an override
file's `levels`).

**Rubric: Artificial Analysis.** The source is the Artificial Analysis Intelligence Index
(https://artificialanalysis.ai/leaderboards/models), read from its free Data API:
`GET https://artificialanalysis.ai/api/v2/language/models/free`, page by page, with the key in the
`x-api-key` header (100 requests a day; Atomic reads a few pages a week). The older
`/api/v2/data/llms/models` answers 410 since 2026-11-04. Each effort is listed as its own model
("GPT-6 Astra (medium)", "Claude Opus 5.5 (Adaptive Reasoning, High Effort)"); Atomic splits the
name into the model and its effort. Attribution to https://artificialanalysis.ai/ is required:
Settings shows it under the classes matrix and `GET /api/model-levels` returns it.

1. **Medium and high only.** A model is graded on its medium and high reasoning-effort variants,
   never max, xhigh or low. Its score is the mean of the two Intelligence Index scores when both
   exist, else whichever exists, else its default (or non-reasoning) variant.
2. **Estimates, flagged.** A model listed only at other efforts gets its xhigh score, else its
   max score minus 3, and Settings marks it "estimated". A model listed only at low or minimal
   effort has no score, and the next source decides. On 2026-09-25
   that applied to Kimi K3 (max 43.6, so 40.6), GLM-5.3 (max 44.8, so 41.8), Claude Opus 4.8,
   Claude Fable 5 and DeepSeek V4 Pro.
3. **Bands.** Mezcal at 50 and above, Plata 44 to below 50, Reposado 38 to below 44, Añejo below
   38. The bands are editable in Settings.
4. **Overrides.** A person can set any model's class in Settings; the override wins, is shown as
   one, and the data's own class stays visible beside it.
5. **Ordering within a class.** The weekly rankings' rank first when a model's class came from
   them. Then **Mezcal puts the strongest model first** (2026-12-23), and the other classes the
   cheapest per task, then cheapest per token, then fastest, from the variants the score used.
   Subscriptions still come before API keys when a ladder is walked. A row without a cost per task
   keeps the bundled figure for the same Artificial Analysis row.
6. **Effort.** Atomic's per-model effort (low, medium, high) maps to the variant of the same
   name; Settings lists every variant, and the chip shows the effort the bot asks for.

**Source chain.** Per model, the first of these with a score decides, and Settings says which:

1. a person's override;
2. the Chibitek rankings: the weekly Perplexity report's `atomic-classes` block, published as one
   JSON document (`server/model-levels/chibitek-rankings.ts`; the URL is overridable with
   `CHIBITEK_RANKINGS_URL`). Fetched on the same weekly refresh, last good kept, a 404 means not
   published yet. It carries the class and the rank; the rank orders the class ahead of cost and
   speed, so the report sets the fallback order with no app build. A person's override still wins;
3. Artificial Analysis, fetched with the key (live, or its last good fetch). Rows fetched more
   than 14 days ago (`AA_STALE_AFTER_DAYS`) give way to a newer fetched LMArena grade for the
   same model; they still supply its cost and speed;
4. the keyless LMArena boards on Hugging Face (`lmarena-ai/leaderboard-dataset`, CC BY 4.0), when
   there is no key, the Artificial Analysis fetch fails or is stale, or it has no score for the model: the
   model's overall percentile among the models in Atomic's own catalog, whatever accounts are connected (the mean of its scored capability
   percentiles, below), by quartile: 0.75 and above Mezcal, 0.50 Plata, 0.25 Reposado, else Añejo;
5. the bundled baselines: Artificial Analysis rows recorded from the API on 2026-09-25
   (`server/model-levels/aa-baseline.ts`), then the LMArena rows (`baseline.ts`);
6. inheritance: a version newer than every graded version of its own family takes the class of
   the newest graded one (`claude-fable-5-3` while 5-2 is the newest graded), shown as source
   `inherited` with the id it came from, and it is listed on generated ladders. A
   `<family>-latest` alias inherits the same way. Never across families, never for an older or
   in-between version, never when the two readings of a minor version disagree (4.20 against
   4.7), and never for a local Ollama tag or an id that still carries a provider prefix;
7. Añejo, as a default. A local Ollama model nothing grades is Añejo.

**Names and ids.** Matching is exact after one normalization (`server/model-levels/model-ids.ts`):
lower case, with dots, spaces and brackets as hyphens, so `claude-fable-5.1` and
`claude-fable-5-1` are one id.

- **Variants.** An engine id's trailing effort and speed parts (`-minimal`, `-low`, `-medium`,
  `-high`, `-xhigh`, `-max`, `-fast`, `-thinking`) are taken off until a known model is reached,
  so every variant has its model's class. `-latest` is taken off only when what is left is a
  known model. `qwen*-max` and `grok-N-fast` name models and are kept whole.
- **Ladders.** Variants are kept as `variantRuns` and are not ladder rungs. An engine that offers
  a model only at named efforts gets one rung, its thinking-high or high id.
- **Leaderboard rows.** A row counts for a model when its name is listed in the catalog
  (`aliases.ts`), or when the name without its effort part equals one of the model's ids. A
  listed name wins, and the bundled catalog's names win over an engine's label.
- **Overrides.** An override for a model's id, in any spelling, applies to all its variants. An
  override for one variant's id applies to that id alone, which is then listed apart.

The key comes from `ARTIFICIAL_ANALYSIS_API_KEY` in the server's environment, else that line of
`~/.atomic/.env` (Atomic Engine's file; `KEY=value` and `export KEY="value"` both read). It is sent
only to Artificial Analysis, never stored in config.json or a cache, never logged, and never sent
to the renderer or returned by an API (`GET /api/model-levels` says only whether one is set).
Artificial Analysis is never scraped: without a key, only its API's bundled rows are used.

**LMArena as the secondary signal.** The LMArena capability boards are kept as the keyless
fallback above, and each model's per-capability class from them is in the API for reference.
They do not rank models within a class (cost and speed do). Their weights:

| Capability | Weights |
|---|---|
| Agent work | `agent` 0.5, `agent_task_outcome_explicit` 0.3, `agent_steerability` 0.2 |
| Tool reliability | none: `agent_tool_hallucination` is saturated (top 20 scores identical on 2026-11-18), still fetched, weight 0 |
| Coding | `webdev` 1.0 |
| Research and search | `search` 0.6, `search_factuality` 0.4 |
| Writing and documents | `text_style_control` 0.4, `text` 0.3, `document` 0.3 |

Per board, a model's percentile is the share of the other catalog models on that board it scores
above; a capability's is the weighted mean over the boards the model is on, lifted one class at
most when the top of its confidence interval reaches the next quartile.
`nebius/SWE-rebench-leaderboard` and `gorilla-llm/Berkeley-Function-Calling-Leaderboard` were
checked and skipped (neither publishes per-model results).

**Tiers ask for a class.** Engineering: Mezcal. Orchestrator, Research and Writing: Plata. Every tier's ladder starts with Atomic Engine (Auto) (Erick, 2026-11-15; see "Atomic Engine (Auto) is the default" below). Under it, Chibi (Orchestrator) falls back to Claude: Claude's best two models graded Plata (or Claude's default), and other providers only when no Claude account is free (Erick, 2026-10-13: open-weight models broke its orchestration; on 2026-11-15 Erick moved Chibi to Atomic Engine (Auto), which walks subscriptions first and fails over by itself).
Routine: Reposado. The defaults are editable per tier in Settings. Each tier's ladder is
generated from the classes: every model in its class, in the order above, each model's engines in
the alias table's order, then spread across providers (below; Atomic Engine (Auto) leads every tier and the Orchestrator keeps Claude right after it). A person can still reorder,
add, remove or pin; an edited ladder is kept as edited, an unedited one follows every refresh.

**Harness-aware order (Erick, 2026-11-13).** A class comes from the model's leaderboard score
alone, yet the same model does better or worse work depending on the harness that drives it: Grok
Bot ran models graded below the frontier and gave better output overall. Ladders used to give
Claude and ChatGPT their first two rungs. They no longer do; no provider has a reserved place. A
generated ladder is now:

1. Every rung in the class, sorted by harness weight (`shared/harness-weights.ts`): a model maker's
   own agent harness is 1 (Claude, Codex, Grok, Antigravity, Muse Code, Kimi, Vibe, Qwen), Hermes
   (the Atomic Engine) 0.9, the other multi-model agent harnesses 0.8 (Cursor, OpenCode, Droid),
   and plain API plans with no agent loop 0.5 (Ollama Cloud, OpenAI-compatible, Mistral, MiniMax).
   Between equal harnesses the model's rank in the class decides, as before.
2. Then one rung per provider per round, each provider's best rung first, so every plan a person
   has is used before any provider's second model (unchanged from 2026-10-23).

Atomic Engine (Auto) holds the first rung of every tier (Erick, 2026-11-15). The Orchestrator then
falls back to Claude: Chibi's Claude rung, then Claude's best model in the class, hold its next two
rungs (Erick, 2026-10-13); the rest follows the order above. Classes are
untouched: the weight only orders rungs inside one.

The weekly Chibitek rankings document may carry `"harnesses": { "<driver kind>": <0 to 1> }`,
which replaces any of the weights above without an app build; harnesses it leaves out keep their
default. The next step is to measure the weight from Atomic's own turn ledger (failovers, tool
call failures, stops) instead of setting it by hand.

**"<Model> · Any subscription" (Erick, 2026-11-13).** A rung has three choices in Settings, and
only the first is ever a default:

- **<Provider> · Default account**: one account of that provider.
- **<Provider> · Any account**: every subscription account of that provider.
- **<Model> · Any subscription**: every subscription, of any provider, that serves that model.

An Any subscription rung (`anySubscription` on the ladder entry, which needs a model) is expanded
when a turn walks the ladder (`expandAnySubscription` in `server/ladder-order.ts`): one rung per
engine the catalog lists for that model, the rung's own engine first, the others by harness
weight, every account of each. A route the ladder already names keeps its own place. API keys
that serve the model still join only the ladder's last band. A provider's own bot (Claude,
ChatGPT, Muse and the rest) prefers its own provider, then uses the class ladder when its company accounts are unavailable. Personal subscription bots retain their personal boundary.

A rung's provider is its engine's subscription provider (`SUBSCRIPTION_PROVIDERS` in
`shared/subscription-bots.ts`), else, on a harness that reaches several hosts, its model's host
(`modelHost` in `shared/engine-choices.ts`: Nous Portal on Hermes, OpenCode Go), else the engine itself. Rungs stay within the class and the ladder
is still cut at 24 rungs. API keys stay last when the ladder is walked, failover still tries every
subscription in the class before another class, and a class with only Claude and ChatGPT models
keeps catalog order. Only generated ladders change: a ladder a person saved is kept and walked as
saved, and subscription bots and pinned bots are unaffected.

**Refresh.** Weekly (checked hourly from ten minutes after boot; `OMB_MODEL_LEVELS_REFRESH=0`
turns it off), and "Refresh now" in Settings, Engines and tiers, which is refused to a bot's
capability token (desktop and paired clients only). A refresh fetches Artificial Analysis (with a
key) and the LMArena boards, re-evaluates every model, and regenerates the ladders. A source that
fails keeps its last good rows.

### Automatic failover

1. **Retry.** A temporary error (a short rate limit such as "sending requests too quickly" or a
   plain 429 with no quota words, overload, server error, reset) is retried on the same engine up to
   **two** times with backoff.
2. **Detect a limit.** A usage-limit, quota or plan-limit error (a new `usage_limited`
   classification, with per-engine patterns and structured codes where the CLI provides them) is
   final for that engine, even when the provider words it as a rate limit or sends it as a 429
   (Grok's "Rate limited: ... subscription:free-usage-exhausted", 2026-10-02).
3. **Rest the engine.** Mark it resting until its reset time when the provider reports one,
   otherwise for a cool-down (default 30 minutes, doubling on repeat, capped at 5 hours). Resting is
   per engine and account, shared by every bot, and survives a restart.
4. **Switch silently.** Re-run the same turn on the next subscription, the same class first,
   handing it the canonical conversation (the replay Atomic already does when a person switches a
   bot's engine). Tool side effects are not replayed; only the failed turn's request is resent.
   Examples: Claude Fable 5.1 runs out, the turn continues on GPT-6 Astra (both Mezcal); Grok 4.7
   runs out, it continues on Claude Opus 5 (both Plata), or, when no Plata subscription is free, on
   the closest class below that has one.
5. **Nothing in the chat, nothing on the screen (revised 2026-12-16).** No message, no card, no
   question, no notification, no Chief turn and no interruption to Chibi or the person: a fallback
   never stops the work. The model chip keeps its class label ("Mezcal (Med)"). The switch is
   recorded in the turn's details and inspector log, the usage ledger, each engine's health and
   rest history in Settings, and as one chip in the Chief's Team incidents thread (the Chief is
   not woken and nothing is unread). An automatic placement for the Private Bot never lands on a
   company Mezcal model, which would need the company-cost confirmation; it uses company Plata or
   lower, and a Mezcal model the person picks themselves still asks. The small "Switched from
   Claude to Codex" banner is OFF by default and is something a person turns on, per device:
   desktop Settings > Engines and tiers ("Show a banner when a turn switches engines",
   src/lib/engine-switch.ts), iPhone Settings ("Engine switch banner", EngineSwitch). A
   pay-per-use key follows suitable local models automatically. Explicitly paused keys stay paused;
   Private Bot company-cost confirmation and workspace spending limits still apply.
6. **Only when nothing is left.** Every bot, of any tier, pinned or not, falls to the next
   subscription the person has (revised 2026-10-02, see "Every bot falls to the next
   subscription"). The order of what is tried is always: subscriptions in the required class, then
   subscriptions in each lower class (closest first), then in each higher class, then suitable local models in class order, then API keys in
   the required class, then in the other classes in the same order. If nothing at all is available,
   and only then, the turn stops with one plain line saying which engines are resting and until
   when.

### Cost awareness (later)

Atomic already records usage per turn (usage ledger, `docs/verification/usage-ledger.md`). The
ladder can use it to prefer an engine with room left over one close to its limit, and to show each
engine's recent spend and rest history.

### Settings

- **Engines and tiers** page: each tier's class and its generated ladder. Every row has a drag
  handle, a direct position menu, separate provider and model menus, and Remove. Every configured
  subscription, API and local provider stays visible in Add provider even when it already has a
  model elsewhere in the order. Edits remain visibly Unsaved until Save order succeeds; Reset to
  default restores the generated order. The page also has the model classes matrix (below), each engine's health
  (ready, resting until a time, signed out) and rest history, and a "Simulate out of tokens" button
  per engine for testing.
- **Provider names** (2026-10-23, `shared/engine-choices.ts`): every list of engines (the ladder's
  provider and Add provider menus, the model picker's rail, Subscriptions, a bot's model settings,
  the phone) names and orders them the same way, and the server sends the name as `label` on each
  `/api/instances` row.
  - Groups, in order: Subscriptions (Claude, ChatGPT, Gemini, Grok, Kimi, Qwen, Cursor, Muse Code,
    Nous Research, then other sign-ins), Flat plans (Ollama Cloud, OpenCode Go and Zen, the company
    gateway and other OpenAI-compatible endpoints), API keys (pay per use), On this computer (Apple
    Intelligence, local Ollama, LM Studio), Atomic (Atomic Engine, Hermes, pi, Droid). Alphabetical
    within a group, except Subscriptions. An engine that cannot run now sits last in its group with
    the reason.
  - One brand name per entry, never a driver id or a repeated word. An unconfigured slot (an Ollama
    Cloud with no key) is left out when a working account of the same provider exists.
  - A harness that reaches several companies (OpenCode, Hermes) is one entry per host the person
    has a plan or key for ("OpenCode Go", "OpenRouter", "Nous Research"), and each entry's model menu
    lists only that host's models, best class first under class headings. The rung itself still
    stores the harness and the model (`{ engine: "opencode", model: "openrouter/..." }`); the model's
    host picks the entry, so older ladders read unchanged. A host the harness also has as its own
    account (OpenCode signed in to Go beside an OpenCode Go key) is shown once.
  - Two accounts of one provider are "Claude · Company" and "Claude · Personal" (their owners), or
    their own names or emails when both have the same owner. Three or more, or two nothing tells
    apart, keep their labels and a notice in Classes & failover and Subscriptions asks the person to
    name them ("You have 3 Claude accounts. Name them so you can tell them apart."); Rename works on
    every engine, not only added accounts. Atomic never invents a name.
- **Model classes** matrix: every graded model and effort with its Intelligence Index, cost per
  task and speed (the variants the class did not count are dimmed), the model's class and score
  (flagged "estimated" when it is), its source and date, a class override, the bands, "Refresh
  now", and the Artificial Analysis and LMArena attributions.
- **Model chip** (top right of a chat): the class and effort instead of the model, "Mezcal (Med)",
  "Plata (High)" (Low, Med, High). A click opens the class menu (2026-10-11): "Automatic (by tier:
  Plata)" and the four classes, each naming the model its ladder would run this bot on now
  (`GET /api/bots/:id/model-classes`, see "A class for one bot or one thread"). Choosing one
  puts this thread, or the thread and the bot, on that class (`setModelClass`); a class with nothing
  ready is disabled. Command-click (Ctrl-click off macOS), or "Choose a specific model" in the menu,
  opens the model picker, which names the actual model ("Now: GPT-6 Astra (Medium)") with a class
  badge beside every model, plus "Save as default" (the thread's model becomes the bot's pinned
  default) and "Reset to default" (the thread and the bot go back to Automatic: no pin, no class).
  A model nothing grades keeps its name on the chip, and its click opens the model picker.
- Each bot's page: tier picker next to the model picker; "Pin to this model" makes the model picker
  authoritative.

## Build order

1. **Tiers, ladders and rebalance.** Tier on every bot, the five tiers above as editable defaults,
   per-turn engine choice from the ladder, and a one-time rebalance that previews the proposed tier
   and engine for every existing bot and applies only what the person approves. Chibi moves to
   Atomic Engine when it is available.
2. **Silent automatic failover.** Retries down to two, `usage_limited` detection, resting engines,
   silent re-run on the next same-class model, records in turn details and Settings, plus tests with
   a fake engine that runs out of tokens and the simulate button.
3. **Model classes.** Weekly grading from Artificial Analysis (LMArena and the baselines as
   fallbacks), the alias table, overrides and bands, ladders generated from classes instead of the
   hand-written defaults, and the class chip.
4. **Cost awareness.** Ladder ordering informed by the usage ledger; spend and rest history in
   Settings.

## Step 1 as built

- **Data.** `WireBot.tier` and `WireBot.enginePin` (`shared/wire.ts`). A bot saved before tiers gets
  its derived tier on load and stays pinned (`enginePin: true`), so nothing moves until a person
  rebalances. New bots are unpinned unless their creator named a model: `POST /api/bots` and
  `create_bot` with a `modelSelection`, team setup (an exact, reviewed model), or an import engine the
  person picked. Choosing a bot's model (bot PATCH, `/model`, a thread switch that updates the
  default) pins it; `enginePin: false` ("Automatic (by tier)") clears it.
- **Ladders.** Workspace config `engineTiers.ladders` holds only the tiers a person edited; the
  defaults are generated from the model classes (step 3). A rung is `{ engine, model?, modelClass? }`:
  an instance id or driver kind, an optional model id (or part of one) and an optional class (a
  stored `level: "L1"` reads as its class). Every ladder is walked in two bands: the subscription engines
  its rungs name, in rung order, and Ollama Cloud (after them when no rung names it); then every key-based engine (those the
  rungs name first, then the rest). (Revised 2026-09-30, see "Billing as built".) Edited through `PUT /api/engine-tiers/ladders/:tier`, never a generic config patch.
- **Per-turn choice.** `resolveLadder` runs synchronously in `startTurn` against the last described
  engines (refreshed by every describe, boot included, and in the background when older than 30
  seconds). It skips engines that are unavailable, signed out, without a model, unable to delegate
  (Orchestrator and any Chief), refused by policy, being reconfigured, or not allowed under the
  thread's approval level. Nothing usable keeps the stored selection. The chosen engine is written
  to the thread's `modelSelection` when the turn is admitted, as a person's switch would be.
- **Which threads.** The ladder applies to threads whose model is Atomic's to choose
  (`TaskRecord.modelAuto`): threads created while the bot is unpinned, and idle threads that still
  ran on the bot's previous default when a person unpinned it (Automatic or rebalance). A thread
  whose model a person chose keeps it, and every thread keeps its model while the bot is pinned.
  (Revised 2026-10-13: unpinning, or a class, now hands over every thread a person did not pick by
  hand, busy ones from their next turn; see "Which threads follow a class set for the bot".)
  Rooms still use the bot's default model, which the rebalance sets to the proposed engine.
- **Rebalance.** `GET /api/engine-tiers/rebalance` previews every visible bot: current engine, stored
  tier, suggested tier, and the engine each tier's ladder would pick. `POST` applies only the listed
  bots: tier, pin or automatic, and the proposed engine as the new default. Busy bots and Chibi on
  any tier but Orchestrator are skipped with a reason. A request carrying a bot's internal
  capability token is refused.
- **Step 2 hook.** `LadderContext.resting` (a predicate on an engine) is where resting engines plug
  in; `resolveLadder` already returns every skipped engine with its reason.

## Step 2 as built

- **Retries.** `RETRY_MAX_RETRIES = 2` (`server/drivers/retry.ts`); `RETRY_MAX_ATTEMPTS` is the
  first try plus those. The count did not change: the old "3" was attempts, which is already two
  retries. Backoff stays 1 s, then 3 s.
- **Expired Claude sign-in.** Auth failures reported in Claude's final result also enter the
  existing fallback ladder. The failed process is closed; an eligible replacement continues the
  same request. The Chief receives a Team incident naming the engine and thread, including for
  delegated work. If no eligible engine remains, the thread shows one line directing the person
  to sign in again in Settings. A successful sign-in clears the account's rest immediately, and
  `retry_thread` can resume the same conversation. Network errors remain distinct from auth errors.
- **Classification.** `server/engine-failure.ts` reads `usage_limited` and `auth_failed` from each
  provider's own words (Claude Code's "usage limit reached|epoch" and "hit your limit, resets
  3pm (zone)", the Anthropic credit balance, Codex and ChatGPT plan limits, OpenAI
  `insufficient_quota`, xAI credits and spending limit, Gemini `RESOURCE_EXHAUSTED`, Kimi
  `exceeded_current_quota`, 402; 401 and 403, "Incorrect API key", "not logged in", expired
  tokens) and parses a reset time when there is one. Every harness's own wording is read (see
  "reset times" in `server/engine-failure.ts` for each sample and its source): epoch seconds
  (Claude's "|1759348800", Codex's `resets_at`), ISO and "2026-08-08 00:00 UTC" timestamps,
  durations ("try again in 2 days 4 hours", "resets in 2d 4h 30m", Gemini's "Please retry in
  41.5s" and RetryInfo `retryDelay`, "Retry-After: 120"), and a time of day with an optional
  weekday, "today"/"tomorrow" or date, before or after it ("resets 3pm (America/New_York)",
  "resets Oct 3, 9am", "resets Thursday 9am", "15:05 on 26 Sep 2026"), in the zone the message
  names (IANA, UTC/GMT offsets, "+02:00", common abbreviations like EDT) or else the local one.
  A reset an agent sends only as data (an ACP error's `data`, Codex's `codexErrorInfo`) is added to
  the reported message by the driver, so it reaches the gate. `classifyError` reads
  these before its transient patterns, so a limit sent as a 429 is never retried. Structured
  codes win where a driver has them: ACP `ProviderErrorCode` (`invalid_credentials`,
  `inactive_subscription`, `quota_or_region_restriction`), Codex `codexErrorInfo`
  (`usageLimitExceeded`, `unauthorized`), and Claude's `authentication_failed` frame, carried as
  `runtime.error.failure`. A third class, `stalled`, is covered under "Stalls" below. Quota and plan
  words always win over a 429 (see "The Grok free-usage incident"); a fourth class,
  `rate_limited`, is a true short rate limit: retried by the drivers that retry, and, when a turn
  still fails on it (on any driver; 2026-12-23), the engine rests 2 minutes (doubling within an hour, capped at 15 minutes, or
  until a stated retry time up to an hour out) and the turn moves the same silent way. A fifth,
  `request_rejected`, is a provider's reasonless 400: the ACP driver tags exactly
  "Internal error: Bad Request (session/prompt ...)" (`isOpaqueRequestRejection`), which is what
  OpenCode reports when Gemini refuses a mounted tool schema. The same request would be refused
  again there, so that engine's provider rests like a stall and the turn moves. A 400 that states
  its reason is left to the model. (2026-10-14: every Chibi turn failed this way on OpenCode Go +
  Gemini 3.8 Flash and never moved.)
- **Resting.** `server/engine-rest.ts`, `~/.atomic-app/engine-rest.json` (atomic write, 0600),
  keyed by engine instance and signed-in account (email or organization). `usage_limited`: until
  the reported reset (trusted up to 8 days out; never tried before it, and a later report never
  shortens it), else 30 minutes doubling on each repeat within 24 hours, capped at 5 hours. The
  rest history (last 50) logs each limit: engine, account, provider scope, model, reason, the
  provider's reset words (`resetText`), the rest's end (`until`), whether the provider stated it
  (`resetStated`), when it was hit (`at`), and `backAt`, when the engine next finished a turn after
  the rest ended. The pay-per-use notice's return time is the soonest rest's `until`, so a stated
  reset wins over a guessed cool-down. `auth_failed`: 30 minutes, ended early by a registry refresh at least a
  minute later that reports the engine signed in; Settings says "Needs sign-in". `stalled`: 10
  minutes, doubling on each repeat within an hour, capped at 1 hour; Settings says "Not
  responding, resting until HH:MM". `request_rejected`: the same lengths as `stalled`, on the
  failing provider only; Settings says "Request refused". `simulated`: 10 minutes. It plugs into `LadderContext.resting`, so every turn start passes over a resting engine.
- **Silent re-run.** `server/engine-failover.ts` watches each direct turn on the bot's own engine
  (not cloud runners, rooms or hosted workspaces). The engine's report of the limit (its
  `runtime.error`, or the text a CLI prints as a reply, which drivers mark `synthetic`) is held
  back. When the turn completes failed with such a limit, the engine rests and `startTurn` runs the
  same turn again at once, on the engine `resolveFailover` picks: subscriptions in the required
  class, then subscriptions in every other class (lower ones closest first, then higher ones), then
  API keys in the same class order, walking each class's generated ladder plus every other
  subscription engine the person has whose model is graded in that class. A rung's class is the one
  written on it, else its model's class (`server/model-levels`, an override included), else, for an
  engine the tier's own ladder names, the tier's class (the ladder vouches for it); an engine
  nothing names or grades counts as Añejo. **No try cap (2026-11-22):** a turn keeps moving to
  the next engine until one answers or every engine it may use has failed or is resting. Each engine is
  tried once per turn; the only bound is a loop guard at the longest ladder (24 engines). The two-try cap
  that stood here from 2026-10-26 ended every hard stop of 2026-11-20 to 22 with ready engines left
  (see "Reliability review" below). The re-run reuses the person's message (nothing is appended), and the new engine
  gets the canonical conversation through the same replay a person's model switch uses (it is a
  fresh engine for the thread, so `engineIsFresh` replays the transcript); only the failed turn's
  request is resent, and the harness runs no tool again.
- **Partial output.** An answer the old engine had started stays in the chat: streamed text
  becomes a message. The new engine gets the request plus a note quoting what the person already
  saw and naming the tools that already ran ("do not run them again"), and the replay leaves those
  messages out so they are not sent twice. Tool side effects are never replayed by the harness.
- **Pinned bots.** The pin is a preference, not a reason to fail the person's turn. A pinned bot
  (or a thread whose model a person picked) moves only when its engine is resting or signed out, to
  the next subscription the person has: its model's own class first (its class, else the tier's),
  then any other class, then a key. The move lasts for that turn: the pin, the bot's model and the
  thread's model stay as they were, so the next turn goes back to the pinned engine once it is
  free. When a pinned engine is already resting at turn start, the turn starts on the stand-in
  directly; when nothing at all is free, the turn is refused with the one plain line (HTTP 409,
  `engines_resting`) and nothing is sent to the resting engine. A tier-managed thread records the
  new engine, as a ladder choice would.
- **Silence and records.** No error card, chat message, Chibi notice or app notice for a switch
  (the fading desktop notice of step 3 was removed on 2026-09-30: the only notice about engines and
  billing is the pay-per-use one). The inspector log gets `turn.engine_failover` (reason, from,
  to, the new model's class, resting until, attempt, whether a class was dropped); the usage ledger books what the old engine spent in a row carrying
  `failover: { reason, to }`, not counted as a turn of its own; Settings, Engines and tiers shows
  each engine's rest and the last rests. Only when nothing is left does the turn stop, with one
  line such as "Every engine this bot can use is resting, so this turn stopped: Claude is resting
  until 15:40, Grok needs sign-in." A turn the person stopped is never moved.
- **Stalls.** An ACP engine that goes fully silent after the prompt (nothing on its stdout for the
  whole idle window, with no approval open and no tool running) is stopped by the driver's idle
  guard (`server/drivers/acp/core.ts`), which tags the `runtime.error` with `failure: "stalled"`;
  `classifyEngineFailure` also reads the guard's own text. The engine rests as above and the turn
  moves like any other failover, silently: the guard's message (which names
  `OPENMAUS_ACP_PROMPT_IDLE_TIMEOUT_MS`) is held and dropped, so a setting is never shown to the
  person. A partial answer stays, per "Partial output". When the ladder is exhausted the one stop
  line names it: "Hermes is not responding, and no other engine at the same level is free, so this
  turn stopped." Claude and Codex have no driver-level idle guard; only the harness's 20-minute
  turn watchdog (`OMB_TURN_STALL_MS`) covers them, and it does not fail over.
- **Idle window per engine.** 180 s by default. A harness known to be slow to its first token sets
  `AcpSupport.promptIdleMs` (Hermes: 300 s, since it loads its env and may retry and fall back
  across providers in its own process; Atomic Engine: 600 s, since it gives each of its accounts
  180 s of silence before it moves to the next and says nothing over ACP while it does), and a
  reasoning model (`thinking`, `reasoning`, `r1` in the id) gets 300 s. Nothing gets less than
  180 s. `OPENMAUS_ACP_PROMPT_IDLE_TIMEOUT_MS`, when set, still wins for every engine (0 disables
  the guard).
- **Sign-in pre-flight.** A pinned engine that the last registry refresh reports signed out
  (`authenticated: false`) moves to its same-class stand-in at turn start, as a resting one does
  (ladders already skip signed-out engines). An ACP support with `requireAuthenticationBeforeSpawn`
  refuses with `failure: "auth_failed"`. During a turn, while nothing has reached the person yet,
  the ACP core reads the agent's stderr for a provider refusal (`logAuthFailure`: a 401 next to
  unauthorized, authentication, API key or credentials; "invalid/incorrect API key";
  `authentication_error`, `invalid_api_key`, `invalid_authentication`). A match fails the prompt at
  once as `auth_failed` (setup), closes the agent (it would keep retrying), and the turn moves
  without waiting for the idle guard. This is the Hermes case: a rejected Kimi key, a 401 it
  swallows while it retries and falls back. The log line is matched, never kept or shown.
- **Settings.** Engine health lists every engine with "Resting until HH:MM", "Needs sign-in" or
  "Not responding, resting until HH:MM",
  "Simulate out of tokens" (10 minutes, reason simulated) and "Clear", and the rest history.
  `POST` and `DELETE /api/engine-tiers/engines/:instanceId/rest`; a bot's capability token is
  refused (desktop and paired clients only).
- **Not done here.** Budget-capped gateway keys resting like engines waits for step 4's spend data.
  (Research and every other tier now leave their class for another subscription: see "Every bot
  falls to the next subscription".)

## The Grok free-usage incident (2026-10-02, fixed in 0.1.124)

Erick's Research bot, pinned to Grok 4.7, ran several tools; then Grok's subscription ran out of
its included free usage, and the Grok ACP agent reported it mid-turn as a `runtime.error`, then
`turn.completed`:

> Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've
> used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour
> window ... tokens (actual/limit): 1002819/1000000. Upgrade to a ...

Nothing in `classifyEngineFailure` matched it (no "usage limit", "quota" or "credits" words), so
the failover gate let the `runtime.error` through: the person saw an error chip, nothing rested,
nothing failed over, and the next two turns did the same. `server/drivers/retry.ts` would also have
called it a transient 429.

- **Classification.** Quota and plan exhaustion wins over a 429 or a "Rate limited" prefix:
  `free-usage-exhausted` and any `*usage-exhausted` code, "used all the included", "included free
  usage", "Usage resets", "tokens (actual/limit)", `subscription:` codes about usage, limits or
  quotas, "usage limit", "quota exceeded/exhausted", and "upgrade to" with a 429. A true short
  rate limit ("sending requests too quickly", a plain 429, "Too Many Requests" or "rate limited"
  with no quota words) is `rate_limited`, retried where the driver retries. Gemini's
  `RESOURCE_EXHAUSTED` stays a usage limit unless it says it is about speed (the 21:58 message
  that day, "Some resource has been exhausted: You are sending requests too quickly", is now a
  short rate limit, not a 30-minute rest). The Grok ACP support also tags the error structurally
  (`classifyGrokError`, `quota_or_region_restriction`, so `runtime.error.failure` is
  `usage_limited`).
- **Mid-turn.** The failover gate already holds any classified `runtime.error`, including one
  after tool calls, not only turn-level failures: the partial answer and the tools that ran stay,
  the turn continues on the next engine, and the error reaches only the inspector and the rest
  history.

## The expired OpenCode key incident (2026-10-19)

Chibi had delegated to Executive Assistant. The delegated result woke Chibi to review it (a
`cardContinuation` turn). Its engine, Codex, was signed out. Codex retried on its own and sent ten
`error` notifications with `willRetry: true`: "Reconnecting... 1/5" through "5/5", twice, each
with `codexErrorInfo.responseStreamDisconnected.httpStatusCode: 401`. The Codex driver posted
every one as a `runtime.error`, so the person saw the whole Reconnecting loop. The turn then
failed over to OpenCode, whose API key had expired. OpenCode answered with JSON-RPC `-32603`:

> Internal error: This API key has expired. Create a new API key in OpenCode Console and replace
> it in your client or secret store. Signing in again will not renew this key.

Nothing recognised that. `AUTH_FAILED` allowed "api key is expired" but not "has expired", and
`classifyOpenCodeError` read only codes. The raw text reached the chat, the turn died with "Did 0
tool calls", and nothing rested. Every later turn hit the same dead key, and the stale Codex
sign-in, again: a refresh where the engine still claimed to be signed in ended the auth rest after
one minute.

The fix follows OpenRouter's routing. Any error is a reason to try the next candidate, and a
provider that just failed is deprioritised so it is not hammered.

- **Dead credentials.** `CREDENTIAL_DEAD` (`server/permanent-failure.ts`) covers an expired, revoked
  or disabled key, and "signing in again will not renew". It classifies as `auth_failed` with
  `permanent`. The ACP core reads it from any agent's words (`classifyAcpError`), and OpenCode's
  support reads it too. Since 2026-12-23 it also covers a key account's dead access token: a 401
  that names `invalid_api_key` and says the token is invalid or expired (a Qwen account had taken
  59 half-hour rests on it). A lapsed OAuth login is not this, and keeps its 30 minutes.
- **Permanent failures (2026-12-23).** `isPermanentFailure` (`server/permanent-failure.ts`) is the
  one place that decides a failure lasts until the person acts. Besides a dead credential it knows
  two `provider_error` causes: the plan does not include the product ("Your current subscription
  does not have access to Kimi Code") and the model was retired ("This model has been retired").
  The failover gate asks it for every failed turn, however the failure was read. A permanent
  failure takes the dead-key rest below (`permanent` on the rest entry), where a `provider_error`
  used to come back after a minute and be tried again all day. `failureRest`
  (`server/injected-model-rest.ts`) says whose rest it is: a plan without access rests the account
  (one provider on Hermes), and a retired model rests that model alone, so the account's other
  models still run. Atomic Engine itself never takes the long rest: it owns no account, so the
  account's own engine takes it when a turn fails there. Settings shows these two as an ordinary
  rest ("Resting until" and a time of day) and "Provider error" in the history; only a dead key
  or token says "API key expired". A turn with no other engine to move to takes no rest and shows
  the provider's own words, as before.
- **Dead-key rest.** A dead key rests the whole account, with no provider scope, so Atomic Engine
  skips it through `resting_until` as well. The rest lasts up to 7 days (`keyExpired`). It is
  probed silently from 30 minutes on, doubling. A refresh that still sees the key configured never
  ends it. Saving a new key for the account ends it at once. Settings > AI & accounts > Engine
  tiers says "API key expired".
- **Stale sign-in claims.** An `auth_failed` rest records whether the engine claimed to be signed
  in when it failed (`reportedSignedIn`). Such a rest ends early only after a refresh sees the
  engine signed out and then signed in again. Otherwise it runs its 30 minutes.
- **Codex fails fast.** A `willRetry` notice is never shown. When its `httpStatusCode` is 401 or
  403, the turn fails at once as `auth_failed`, so failover moves it in about a second instead of
  after ten reconnects.
- **Any other error (`provider_error`): any failure counts (revised 2026-10-26).** The gate holds
  every `runtime.error` while a turn is watched. A failed turn with no recognised cause moves to the
  next engine as `provider_error`, even when part of the answer or a tool run already reached the
  person (the next engine is told what was said and which actions ran, as for a usage limit) and
  even when the engine gave no words at all. Only a turn the person stopped (interrupted or
  cancelled) ends as it did. The engine then rests for 1 minute,
  doubling within an hour, capped at 2 hours. That rest is the circuit breaker. With nowhere
  to go, the turn ends with the engine's own report, as before.
- **One plain line.** When everything is used up, the stop line names each account in plain words
  ("OpenCode's API key has expired", "Codex needs sign-in") and ends "Fix it in Settings > AI &
  accounts." It never quotes the provider.
- **Error categories.** `runtime.error.category`, `tool.errorCategory` on the chat line and
  `category` on HTTP error bodies: `connectivity`, `provider`, `account` or `failover_exhausted`.
  The iPhone shows a lost connection only for a real transport failure. A model or account failure
  on a reachable computer is never shown as "couldn't connect".
- **Not yet covered.** Team-room member turns (`runGroupMemberTurn`) do not pass through the
  failover gate.

Tests: `server/expired-key-failover.e2e.test.ts`. It reproduces the incident through the real
server with fakes, covering direct chat, a signed-out Codex, a routine that delegates and the
Chief's wake after the result, the delegated worker's own turn, and the one plain line.

## Every bot falls to the next subscription (2026-10-02)

Erick's rule: every bot (old, current and new; pinned or not; any tier) fails silently to the next
subscription the person has. `resolveFailover` walks:

1. subscriptions in the required class (the tier's ladder, then any other subscription engine whose
   model is graded in it);
2. subscriptions in each lower class, closest first, then each higher class, closest first (each
   class's generated ladder plus the person's other subscription engines graded in it; an engine
   nothing grades counts as Añejo, and a multi-provider engine offers each of its flat-plan models);
3. pay-per-use keys, required class first, then the other classes in the same order, which opens the
   one pay-per-use notice;
4. nothing: the one plain line.

A higher class is taken after the lower ones because the rule is "the next subscription", not "the
next subscription below": a free Mezcal plan is used before a pay-per-use key. Local models keep
their own rule (Engineering and above never fail over onto one). The Private Bot's rules hold in
every pass: `engineTierRefusal` (`ownerAllows`) is applied to every class, so a company bot falls
only through company subscriptions and the Private Bot only through personal ones. A pinned bot
keeps its pin; only that turn moves. A tier-managed turn start whose ladder reaches only a key first
looks for a subscription in another class. Jev's rerun stays in the same class.

**The bot's computer (2026-10-13, fixed after 0.1.134).** A bot (or a conversation) set to work on
This computer, the Local VM or a VPS computer needs an engine with the tools to drive it. Every
engine choice (a turn start's ladder walk, failover, the pinned engine's stand-in, local mode)
passes the turn's computer to one predicate, `canDriveComputer` (server/engine-tiers.ts), and an
engine that cannot drive it is passed over like a signed-out one (skip reason `computer`). The Box
needs no check: its turns run on the Box runner whatever the bot's engine. When no free engine can
drive the computer, the turn stops with one line naming each engine and why, for example "No engine
that can work on this computer is free, so this turn stopped: Kimi needs sign-in; Ollama Cloud
can't control this computer." The incident: Chibi pinned to Kimi on This computer, Kimi resting
after a failed sign-in, every turn moved to Ollama Cloud (Kimi's class, no computer tools) and
failed at mount.

**Signed-out engines in that line, and a model refusal is not a sign-in (2026-11-10).** The line
also names each engine that could drive the computer but was passed over as signed out or
unavailable ("Codex needs sign-in", "Pi is unavailable"), at a turn's start (`restingStop`) and
mid-turn (`finalizeConnectionCapPick`), through `computerStopNames`
(server/computer-stop-names.ts). Before, those engines vanished from it. A 401 or 403 counts as a
failed sign-in only as a status ("API Error: 401", "HTTP 403", "[401]", "failed with 401") or
beside sign-in words, never as a bare number. A signed-in account refused one model (a plan that
does not open a new model, an unknown model id, Claude Code's "issue with the selected model")
rests that model as `request_rejected`, not the account as "needs sign-in"
(server/model-access-refusal.ts). The refusal must name a model: the wrong account ("does not have
access to Claude. Please login again"), a revoked token or a disabled organization stay sign-in
failures.

**Claude never borrows the machine's Anthropic profile (2026-11-10).** The incident behind the
paragraph above: Chibi on This computer stopped with "Claude needs sign-in" for three days while
the Claude app worked. The stop was true. The `ant` CLI's profile (~/.config/anthropic) held an
access token that had expired in August; Claude Code used it instead of its own login,
`claude auth status` still answered signed in (`authMethod: "oauth_token"`), and every turn ended
"Login expired ... re-authenticate your Anthropic profile". Settings showed Claude signed in, so
nothing pointed at the cause, and the rest came back every half hour. Every Claude launch (probe
and turn) now sets `ANTHROPIC_CONFIG_DIR` to a folder that never exists and drops
`ANTHROPIC_PROFILE`, unless the account's own settings name one (`isolateAnthropicProfile`,
server/drivers/claude-auth-status.ts). The CLI then answers for its own login only.

**Silence.** Switching from one subscription to the next makes no interruption and no notification:
no error chip, no "switched to" line or toast, no system message, no stopped or restarted turn the
person can see, no new session or thread. The conversation continues in the same thread and
session; the next engine continues the same turn with the canonical conversation and the partial
answer. The switch is recorded only in the turn's details (inspector, `turn.engine_failover`) and
the rest history in Settings. The desktop app, the iPhone app and the VS Code extension all render
from the same messages and SSE frames, and the held error reaches none of them, so none shows
anything; the only notification is the ordinary "<bot> finished" one for the reply. The only
user-facing message about engines stays the one-time pay-per-use notice.

## Knowing when an engine is back (2026-10-02)

- **Exact rest end.** A stated reset always wins: a timestamp, "resets at 3pm (zone)", a
  Retry-After, or a reset field in an ACP error's data (`resetHintFromData`), as before. A rolling
  window with no time ("Usage resets over a rolling 24-hour window") is read as `windowMs` (minutes,
  hours, days or weeks; at most 7 days). Grok's message gives token counts but no times, so the
  soonest moment it has room cannot be computed: the rest runs to the window's end, the latest it
  can be (`known: "computed"`), and silent probes look for room sooner.
- **Probes** (`server/engine-probe.ts`). The first probe runs an hour after the limit, then
  doubling after each probe that finds the engine still out, and on each repeat of the limit within
  a day (so a limit hit again after a rest waits longer before the first probe); never past the
  window's end, which ends the rest by itself. Why an hour and not a fixed 6-hour rest: a probe that
  finds no room costs nothing (the provider refuses it), so probing early and backing off finds the
  room within one doubling of when it returns, while a fixed long rest wastes the subscription for
  hours. A probe is one tiny question ("Reply with the single word OK. Do not use any tools.") on a
  hidden probe thread (`engine-probe-<instance>`), through the engine's own adapter with a fresh
  session in `DATA_DIR/engine-probe`; any ask is refused, and every event on that thread is dropped
  before any subscriber (it never reaches a conversation, a notification or another device). A
  probe that finds room ends the rest at once (`endedBy: "probe"`, `known: "probed"`); one that
  times out (90 s) or fails for another reason backs off like one that found no room.
- **Records.** Every rest stores its end and how it is known: `stated`, `computed`, `probed` or
  `estimated` (Atomic's own cool-down), plus `nextProbeAt` and `probes`. Settings shows "Resting
  until HH:MM at the latest" for a computed rest, and the history says how the end was known and
  "a check found it free again" when a probe ended it.
- **Switch back.** When a rest ends, the next new turn goes back to the bot's preferred engine (its
  pin, or the top of its ladder) with nothing said. A turn in progress is never moved back.
- **Never hammer.** No real turn is ever sent to a resting engine: ladders pass over it, a pinned
  bot's turn starts on its stand-in, and when nothing at all is free the turn is refused at start
  with the one line. Only the silent probe reaches it.

`OMB_ENGINE_PROBE_BASE_MS` and `OMB_ENGINE_PROBE_TICK_MS` shorten the schedule for tests only.

## Billing as built (2026-09-30)

The incident: an unpinned Research bot's turn started on Hermes (Atomic Engine) with
`deepinfra:XiaomiMiMo/MiMo-V2.6-Pro`; earlier turns in the thread had run on OpenCode Go's flat
plan. DeepInfra bills per token and the account had no balance. Hermes caught the provider's
HTTP 402 and answered it as the reply ("Billing or credits exhausted: HTTP 402: You need positive
balance to do inference. ..."), ending the turn as a success, so the error was posted as the bot's
reply, nothing rested and nothing failed over.

- **A billing error delivered as the reply.** `replyEngineFailure` (`server/engine-failure.ts`)
  reads the Hermes shape only: the reply starts with "Billing or credits exhausted", or with
  "HTTP 402:" followed by the provider's own billing words (positive balance, insufficient
  balance or credits, add credits, top-up), and is at most 2,000 characters. The failover gate
  holds reply text while it may still be that error (`mayBeReplyFailure`: a start of one of those
  heads), releases it in order as soon as it cannot be, and when the completed reply is the error
  and the turn ran no tool, it counts as `usage_limited`: the turn that ended "ok" is failed and
  moves silently like any other. Research that mentions billing, credits or a 402 is an answer.
- **Billing per model.** Hermes and Atomic Engine run models from many providers as
  `<provider>:<model>`. Each model is paid as its provider is (`modelBilling` in
  `server/harness-import/engine-policy.ts`): Nous Portal, Kimi Coding, OpenCode Go, ChatGPT
  (openai-codex), GitHub Copilot and Qwen sign-ins are flat plans; local providers (Ollama, LM
  Studio, vLLM, llama.cpp, custom) are local; every other provider (DeepInfra, OpenRouter, any
  plain API key) is billed per token. A rung whose model on such an engine is billed per token is
  walked in the key band. Where several of the engine's ids contain the rung's model, a flat plan's
  copy is taken first; a thread stored on a per-token copy does not keep it while a plan's copy is
  free.
- **Rest per provider.** A usage limit or failed sign-in on one provider of a multi-provider
  engine rests that provider only (`EngineRestEntry.scope`, e.g. `deepinfra`); a stall rests the
  whole engine. `LadderContext.resting` takes the model so a scoped rest passes over just those
  models. Settings shows the engine as free and lists the scoped rest in the history as
  "Hermes (deepinfra)".
- **A provider account's billing decides.** An engine added as a provider account is paid as
  the account is (`shared/provider-accounts.ts`): the Qwen Coding Plan on an OpenAI-compatible
  endpoint is a subscription even though the driver is per-token and its snapshot says metered.
  Ollama Cloud is a subscription. Without an account, the driver and snapshot decide as before.
- **Local models on Atomic's own rungs.** Failover on Atomic's own ladder passes over a local
  model (`isLocal`: a local host's model, a local provider on Hermes, or a model the levels mark
  local) unless the tier may drop a class (Writing, Routine) and the class being filled is Añejo.
  Engineering bots start on Atomic Engine (Auto) and may end a turn on a local model inside the
  engine (Erick, 2026-11-16).
- **`server/drivers/retry.ts`.** Its terminal 402/quota/billing pattern was checked: it only
  decides that such an error is not retried on the same engine; the failover classification is
  `classifyEngineFailure`, read first. (2026-10-02: a `rate_limited` reading is transient there.)

## Pay-per-use notice

The one thing about engines and billing the person hears of. When a turn (start or failover) is
placed on the key band because every subscription in its class is resting, signed out or
unavailable, Atomic runs it there at once (API keys are automatic within the budget) and opens a
pay-per-use episode (`server/pay-per-use.ts`, `DATA_DIR/pay-per-use.json`). The first such turn
announces the episode to the app (SSE frame `engines.pay_per_use`, Administrator streams only):
one notice, never a chat message, never per turn or per bot. An app that connects or launches while an
episode is in progress reads it from `GET /api/engine-tiers` (`payPerUse`) and shows the same
notice, still once per episode id on that device. It says when the soonest subscription
is back ("Claude is back Thursday at 9:00 AM") and offers:

- **Keep going** (default): dismiss; turns keep using keys.
- **Use local models (free)**: turns that would use a key run on a model this machine serves until
  the soonest subscription is back (`POST /api/engine-tiers/pay-per-use/local`).
- **Pause until then**: turns that would use a key stop instead, with one line: "Pay-per-use is
  paused until 15:30, when a subscription is back, so this turn stopped."
  (`POST /api/engine-tiers/pay-per-use/pause`; `DELETE` allows pay-per-use again now.)

The episode ends when a turn is placed on a subscription again; the next exhaustion is a new
episode and a new notice. Ollama Cloud is a subscription and never starts one. Settings, Engines
and tiers lists the episodes with the rest history.

## Step 3 as built

- **Classes.** `shared/engine-tiers.ts`: `MODEL_CLASSES`, `toModelClass` (the L1-L4 mapping),
  `DEFAULT_CLASS_BANDS`, `DEFAULT_TIER_CLASSES`, `TIERS_THAT_MAY_DROP_A_CLASS`, `effortShort`.
- **Grading.** `server/model-levels/`: `artificial-analysis.ts` (key lookup, the one request,
  response parsing, name and effort splitting), `classes.ts` (the medium and high rule, estimates,
  bands, the source chain, ordering), `grade.ts` (LMArena percentiles to classes), `aliases.ts`
  (each catalog model's Artificial Analysis name, LMArena names and engine ids; Antigravity's
  effort-named ids carry their effort), `overrides.ts` (classes, bands, legacy levels), `cache.ts`
  (`model-classes-aa.json` next to `model-levels.json`). `createModelLevels` caches the classes
  until a refresh, an override, or a change to the overrides file.
- **Ladders.** `generateLadders` in `server/engine-tiers.ts` builds each tier's default ladder from
  the graded models (`classLadder` per class, ordered by `orderRungs` in `server/ladder-order.ts`, at most
  24 rungs); the server regenerates them on
  every read, so a refresh or an override moves every unedited ladder. `engineTiers.classes` in
  config.json holds a person's tier classes; `PUT /api/engine-tiers/classes/:tier`
  (`{ modelClass }`, null resets) changes one.
- **API.** `GET /api/model-levels` (classes, sources, bands, attributions, never the key);
  `POST /api/model-levels/refresh`; `PUT /api/model-levels/overrides/:model` (`{ modelClass }`);
  `PUT /api/model-levels/bands` (`{ bands }`). Changes are refused to a bot's capability token.
- **Renderer.** `src/lib/model-classes.ts` shares the report; `ModelPicker` shows the class chip,
  the current model and a class badge on each model; `ModelClassesCard` is the Settings matrix;
  `turn.engine_failover` (which now carries `toClass`, and `droppedClass` in place of
  `droppedLevel`) reaches the inspector and the engine-switch banner; the chat adds no message.
- **Computed classes, 2026-09-25 (bundled baseline, no key).** Mezcal: Claude Opus 5.5 (52.4),
  GPT-6 Astra (50.3), Claude Fable 5.1 (50.1). Plata: Claude Fable 5 (46.6, estimated), Claude
  Opus 5 (46.5), Grok 4.7 (46.3), MiMo V2.6 Pro (46.3), Qwen3.8 Max (45.4). Reposado: Grok 4.6
  (43.6), GLM-5.3 (41.8, estimated), GLM 5.3 Flash (41.8), GPT-6 Sol (41.3), GPT-5.6 Sol (40.8),
  Kimi K3 (40.6, estimated), Gemini 3.8 Flash (40.3), Gemini 3.7 Flash (39.4), Claude Opus 4.8
  (38.8, estimated), Grok 4.5 (38.8). Añejo: Claude Sonnet 5 (29.9: high 31.7, medium 28.1),
  Claude Haiku 4.5, GPT-6 Luna, GPT-5.6 Terra and Luna, GPT-5.5, DeepSeek V4.1 Flash (24.7, its
  non-reasoning variant) and the rest.

## Answer checks with Jev

Status: built on `feat/jev-verifier`, 2026-09-26. Opt-in, off by default. No TypeSafe key is set
yet, so it has only run against a fake Jev in tests.

Silent failover keeps a turn going when its engine runs out, but the engine it lands on may do a
worse job. An answer check asks a second, cheap model whether the reply actually addresses the
request, and reruns the turn once when it clearly does not.

**The model.** TypeSafe's Jev (https://typesafe.ai/blog/introducing-system-one-models-and-jev,
https://docs.typesafe.ai/models), a "System One" decision model: it returns probabilities, never
text. One endpoint, `POST https://api.typesafe.ai/v1/systemone` with `Authorization: Bearer <key>`
and `{ state, model: "jev-latest", questions }`, answering `{ model, answers, usage }`. Three
question types: **Noul** (the probability a statement is true, `answers.<id>.noul`), **Choice**
(pick one option, with `probabilities` and `confidence`) and **Score** (a rubric of 2 to 10 levels,
a probability-weighted `score`). Current model Jev 1.13.0: $0.042 per million input tokens,
output free; 64k tokens per request; 1,200 requests a minute; text only; US data centres; zero
data retention only on enterprise plans.

> **Use only TypeSafe's own API** (`api.typesafe.ai`), or Jev through the Vercel AI Gateway
> (`typesafe-ai/jev`). Unofficial resellers (thejevai.com and similar) must never be used: they
> are not TypeSafe, and whatever is sent to them leaves our control.

**What happens.** In Settings, Engines and tiers, "Check answers with Jev after a model switch"
(off by default). When it is on and a turn was finished by an engine silent failover moved it to
(`attempt` 1 or more), Atomic asks Jev one Noul, "This reply addresses the person's request", over
`{ request, reply }`:

- probability at or above the threshold (default **0.35**, settable from 0.05 to 0.95): the reply
  stands;
- below it: the same turn runs once more on the next rung **in the same class** (never a class
  down), through the failover path, told that an earlier reply did not appear to address the
  request; the earlier reply stays in the chat and is left out of the new engine's context. The
  rerun's own reply is not checked again (recorded as skipped, `rechecked`). With no free rung the
  reply stands (`keep`, reason `no_rung`);
- Jev errors, times out (2 seconds, one attempt, no retries) or cannot be asked: the check is
  skipped. It never blocks, delays or fails the turn: it runs after the turn has completed.

Every check is recorded as a `turn.answer_check` event in the thread's inspector log and the
turn's details (decision, probability, threshold, latency, cost, the Jev version, where it reran)
and, when Jev answered, as a usage ledger row (`driverKind: "jev"`, `source: "jev"`, input tokens,
cost at $0.042 per million) that counts toward spend but never as a turn.

**What is sent, and when nothing is.** Only the text of the request and the reply, each scrubbed
(secrets with the shared `redactSecretsInText`, then email addresses and phone numbers) and cut to
4,000 characters. Attachments are never sent. Nothing is sent at all when checks are off, when no
key is set, on a hosted or shared workspace (hosted models, a hosted workspace, or a server whose
loopback is `service` trust), in HIPAA mode (`ATOMIC_HIPAA_MODE=1` for the workspace, or
`hipaa: true` on a bot's record; Atomic has no HIPAA switch of its own yet), or for a turn that
failover did not move.

**The key.** `TYPESAFE_API_KEY` from the server's environment, else that line of
`~/.atomic/.env` (`KEY=value` and `export KEY="value"` both read; the environment wins). It is
sent only to TypeSafe, never stored in config.json, logged, or returned by an API
(`GET /api/jev/answer-checks` says only whether one is set). To go through the Vercel AI Gateway
instead, set `JEV_VIA_VERCEL_GATEWAY=1` and `AI_GATEWAY_API_KEY`: requests then go to
`https://ai-gateway.vercel.sh/v1/systemone` with the model `typesafe-ai/jev`. That path and body
follow the gateway's model listing but have not been verified against a live gateway key; check
it before relying on it.

**Settings API.** `GET /api/jev/answer-checks` returns `{ enabled, threshold, keySet, via,
available, refusal }`; `PUT` takes `{ enabled?, threshold? }`. Changes are accepted only from the
desktop app (the owner's loopback) or a paired client's session, never from a bot's capability
token, a connected assistant, a shared server's service loopback or a hosted workspace. Stored as
`jevAnswerChecks` in config.json, never through a generic config patch.

**Code.** `server/jev/` (client, key, redaction and policy, the check, the offline evaluation),
`server/routes/jev.ts`, `src/components/JevAnswerChecksCard.tsx`, and one block in
`server/index.ts` marked `[jev-verifier]` beside the failover gate.

### Calibrating the threshold (phase 1, offline)

Before turning checks on, run the offline evaluation over recent turns. It reads the data
directory read-only (`events/<thread>.ndjson` and `messages.db`), pairs each finished turn's
reply with the person's request, scrubs both exactly as the live check does, and labels them
anonymously:

```sh
pnpm jev:eval                               # dry run: prints what would be sent, and the estimated cost
pnpm jev:eval --all-turns --days 30         # include turns failover did not touch (they are rare)
TYPESAFE_API_KEY=... pnpm jev:eval --all-turns --live --out ~/jev-calibration.md
```

Options: `--data-dir` (default `$OMB_DATA_DIR` or `~/.atomic-app`), `--days` (14), `--limit`
(100), `--all-turns`, `--live`, `--out` (default `./jev-calibration-<date>.md`). The dry run sends
nothing. `--live` needs a key, asks Jev about each pair one at a time (15 second timeout, no
retries), and writes a report with no text in it: a histogram of the probabilities, the share of
replies each threshold would rerun, and a suggested threshold (the 10th percentile, so about one
checked reply in ten reruns). The suggestion has no labels behind it: read the lowest-scoring
replies before changing the setting.

## Local mode as built

When every subscription that could serve a turn is resting, the pay-per-use notice offers "Use
local models (free)" (`POST /api/engine-tiers/pay-per-use/local`, `PayPerUseEpisodes.useLocal`).
Until the soonest subscription is back (`localUntil`), a turn Atomic would place on the key band
runs on a model this machine serves instead: at turn start (`turnEngineChoice`, both the ladder walk
and a pinned bot's stand-in) and in silent failover (`engineFailover`). It is the person's choice,
so it applies to every tier, Engineering included. Automatic failover on Atomic's own rungs still
never moves Engineering and above onto a local model; when Engineering starts on Atomic Engine
(Auto), the engine's chain may end that turn on a local model (Erick, 2026-11-16). When a turn
finds a subscription free, the episode ends as before.
`server/local-models-mode.ts` holds the parts:

- **Discovery.** Ollama's `/api/tags`, `/api/ps` and `/api/show` (capabilities, kept per name and
  digest), and LM Studio's `/api/v0/models` when it runs, through the same hosts as the local
  inject rows (`server/drivers/local-inject.ts`). LM Studio is read from `/api/v1/models` (size,
  loaded context), and from `/api/v0/models` (no size) when that is not there. Ollama Cloud rows (a
  `:cloud` or `-cloud` tag, or a remote host), embedding models and models whose details list no
  `completion` are left out. The list is read when the person chooses local mode and again, in the
  background, when a turn finds it older than a minute.
- **The model** (`chooseLocalModel`, pure; the plan is `docs/plans/2026-12-01-local-model-picker.md`).
  The largest installed model that does the job and fits (Erick, 2026-12-01; it used to be the
  smallest). It must chat, use tools (bots act through tools) and see images when the turn has
  them, and it is never a specialist (medgemma, ... , `LOCAL_MODEL_DENYLIST`) or a cloud row.
  It fits when its weights plus its KV cache are within 60% of total memory, or 50% on a computer
  that also runs other services (Settings, Local models, "This computer also runs other
  services", off by default; `server/local-model-settings.ts`). The cache is sized for the window
  Atomic Engine asks Ollama for (the Modelfile's `num_ctx`, else the model's own window), never
  more than 131,072 tokens (`LOCAL_CONTEXT_CAP`, Erick, 2026-12-01; the host's provider block in
  the engine's `config.yaml` carries the same `context_length`, which the engine reads as the cap on
  the `num_ctx` it sends), at the
  server's KV cache type (`OLLAMA_KV_CACHE_TYPE` with `OLLAMA_FLASH_ATTENTION`, else f16), from the
  layers, KV heads and head size in `/api/show`; with only layers and embedding size it is bounded
  by layers times embedding length; with neither, by half the weights per 16,384 tokens
  (`server/local-model-memory.ts`). A model of unknown size, or one that loads at under half its
  listed size, is skipped; a loaded model counts at least what the server holds for it; models other
  servers hold in memory count against the budget. Engineering takes a coding model and nothing
  else; other tiers prefer a general model, then a coding one. Each level of memory pressure
  (macOS `kern.memorystatus_vm_pressure_level`, free memory elsewhere) steps one model down the
  list, read at every placement, and the choice never falls back to a cloud model.
- **The engine** (`localEngineFor`). One that lists the model among its Local rows and can serve
  the bot: available, not chat-only, able to delegate when the bot must, not refused, not stalled.
  The engine the ladder had reached goes first, then the bot's own. A subscription engine that is
  resting may still run a local model, which bills nothing.

With no suitable local model (none installed, none fits, none suits the job, no engine lists it),
the turn keeps its key, as it would have anyway, and the server logs why (`[omb-local-mode]`). A
local turn keeps the episode's expected end current but is not counted as a pay-per-use turn.

Atomic Engine (`atomic-engine`, the `customAcp` instance running `atomic acp`, built on Hermes)
lists the local rows too (`customAcpModels`): it used to list only its passthrough id, not marked
Local, so its picker showed no local models. A local pick registers the host in Atomic Engine's
own `config.yaml` (`HERMES_HOME`, else `~/.atomic`) and selects it with `session/set_model
custom:<host>:<model>`, as Hermes does.

Tests set `OMB_TEST_LOCAL_HOSTS` (a JSON map of host id to a loopback `/v1` URL) to point a local
host at a fake server and probe no other host, so an end-to-end test never reads the machine's
real Ollama or LM Studio. It is never set outside tests.

## Testing

- Fake ACP and Claude CLIs have `usage-limit`, `usage-limit-after-text` (Claude) and
  `unauthorized` modes with each provider's real shape, switched per turn by
  `FAKE_CLAUDE_MODE_FILE` and `FAKE_ACP_MODE_FILE`.
- End-to-end (`server/engine-failover.e2e.test.ts`): a bot on a two-engine ladder whose first
  engine runs out finishes the turn on the second with no chat error, records
  `turn.engine_failover` and a ledger row, and rests the first engine until its reported reset; a
  partial answer is kept and continued; a 401 rests the engine as "needs sign-in" and fails over;
  a fully exhausted ladder stops with one line; a pinned bot moves only to an engine in its own
  class and keeps its pin; Simulate and Clear work and refuse a bot's token.
- Reset times end-to-end (`server/engine-reset-times.e2e.test.ts`, fake Claude
  `usage-limit-stated` and fake ACP `quota-retry-info`): Claude states "resets 9:47pm
  (Asia/Kolkata)" and rests until exactly that instant, the next turn passes over it untried, the
  history record has the model, `resetText` and `resetStated`; a Gemini-shaped error whose only
  reset is RetryInfo's `retryDelay` rests the engine that long; the pay-per-use notice names
  Claude's stated return; after a Clear and a successful turn, `backAt` is set.
- Classes (`server/model-levels/classes.test.ts`): a response recorded from the Data API, name and
  effort splitting, the key from the environment and both `.env` forms (and never in a response or
  a file), the medium and high rule and estimates, bands, overrides and the L1-L4 migration, the
  source chain's order, and the baseline's classes. `server/routes/model-levels.test.ts`: the
  API over HTTP, "Refresh now" against mocked sources, overrides, bands and a bot's token refused.
  `server/engine-tiers.test.ts`: generated ladders and same-class failover.
  `src/components/ModelPicker.test.ts` and `src/lib/model-classes.test.ts`: the chip label, its
  stability across a same-class switch, and the notice text.
- Unit: classification against real provider strings and table-driven reset parsing, one row per
  harness phrasing (`engine-failure.test.ts`), cool-down math, the limit log's fields, `backAt`
  and persistence (`engine-rest.test.ts`), the event
  gate (`engine-failover.test.ts`), failover choice by level and band (`engine-tiers.test.ts`), and
  the retry budget of two (`drivers/retry.test.ts`).
- Answer checks with Jev: `server/jev/*.test.ts` (the client against fixtures shaped like the
  documented responses, strict parsing, the 2 second timeout with one attempt, errors without the
  key; both `.env` forms; scrubbing and the HIPAA and hosted refusals; the decisions: off by
  default, low reruns once, high keeps, errors and timeouts skip; the ledger row not counted as a
  turn; the offline evaluation), `server/routes/jev.test.ts` (who may change the setting), and
  `server/jev-answer-check.e2e.test.ts` (the real server with a fake Jev on loopback: off by
  default, keep, rerun on the next rung of the same class, skip when Jev fails).
- The Grok incident end-to-end (`server/engine-usage-exhausted.e2e.test.ts`, fake ACP
  `grok-free-usage`, which runs a tool, streams a sentence, then sends Grok's exact error): a
  pinned Research bot's turn finishes on the next subscription with no chip, no line, no limit
  words, no failure notification, no pay-per-use frame, no new thread and the pin kept; Grok rests
  to the window's end (`known: "computed"`); the next turn skips Grok and sends it nothing; probes
  find it still out and back off, then find room and end the rest, and the next new turn is on Grok
  again; a lower-class subscription is used before a key in the same class; everything resting
  stops with the one line (at turn start, with nothing sent, and mid-turn); a stated reset rests
  until exactly that minute and the next turn after it goes back to Grok. Unit: the exact Grok
  strings, both forms, and the short rate limits (`engine-failure.test.ts`, `drivers/retry.test.ts`,
  `engine-failover.test.ts`), rolling-window rests, probe backoff and success
  (`engine-rest.test.ts`), and the class walk (`engine-tiers.test.ts`).
- Manual: "Simulate out of tokens" on one engine, then watch a bot continue on the next.

## The Private Bot and account owners (0.1.124)

Every engine instance is Company or Personal (docs/chibitek/team-room-and-personal-bot.md,
"Private Bot as built"). The ladders, failover (every class it walks), stand-ins, local mode, rebalance and the
pay-per-use band all read one refusal (`engineTierRefusal`, skip reason `owner`): company bots
never land on a Personal account, and the Private Bot never on a Company one. The Private Bot
has its own pay-per-use episodes (`scope: "personal"`), whose keys run only after the person's
yes, and stops with one line when nothing personal is free. An unapproved company key is asked for
the same way, in an episode marked `company: true`.

## Subscription bots: the one failover exception (0.1.126)

A subscription bot (docs/chibitek/subscription-bots.md) runs only on its own provider's accounts.
Every selection point passes other engines over (skip reason `provider`). It fails over silently only
to another account of the same provider and the same owner. It never uses a key or opens the
pay-per-use notice.

**No cross-provider fallback (2026-11-13).** With no account of its provider free, a subscription
bot's turn stops with its one line. It never runs on another provider's subscription, and it never
runs another host's model through its own harness (a `host::model` id such as an Ollama Cloud model
listed by Claude Code). The session fallback of 2026-10-26 is removed. The notice above the composer
still offers a handoff: **Download handoff** (Markdown of the recent turns, no tool activity) and
**Hand to** a company bot the person picks (Chibi by default).

## A class for one bot or one thread (2026-10-10)

A person can put a bot, or one of its threads, on a model class from the model menu, instead of
the class its tier asks for. A bot chooses its engine in exactly one mode (`EngineMode`,
`shared/engine-tiers.ts`): **Automatic (by tier)**, a **class**, or **pinned** to a model.

- **Data.** `WireBot.modelClass` (absent: the tier's class) beside `enginePin`; never both. A class
  clears the pin, a pin clears the class, Automatic clears both (`engineModeFields`, used by
  `Store.setEngineTier` and `switchTaskModel`). A thread's own choice is the private
  `TaskRecord.engineClass` (a class, or `"tier"`), set with `modelAuto`; picking that thread's model
  clears both. `threadEngineMode` reads a thread: a person's model, else its own class, else its
  bot's mode. Records written before this read as before; a record with both a pin and a class
  loads as pinned.
- **Turns.** `enginePlan` (`server/index.ts`) gives every turn start, failover, Jev rerun, Private
  Bot placement and subscription bot its mode, class and ladder. The tier's class keeps the tier's
  own ladder (including edits, Atomic Engine (Auto) first and Chibi's Claude rungs after it); another class walks that
  class's generated ladder (`ladderForClass`). Failover is unchanged and starts from that class:
  its subscriptions, then the other classes, then API keys last. A subscription bot on a class takes
  its provider's best model in it (on Automatic it keeps the flagship). A sweep stays Routine.
- **A turn keeps its plan (2026-10-13).** A turn's plan (`EnginePlan`: tier, mode, class, ladder)
  is taken once when it starts and travels with it (`FailoverTurnRecord.plan`, `TurnFailover.plan`):
  its failover, its Private Bot placement and its Jev rerun read that plan, never the store. A class
  chosen for the thread or the bot while a turn runs is saved at once and applies from the next
  turn; the running turn finishes in the class it started with.
- **The class menu previews the turn's plan.** Each option comes from `enginePlan` with that class
  (`classSelection` takes the plan), so the preview and the turn cannot drift: on Chibi's Primary
  Bot sweep while it is routed as an internal sweep, every option uses the Routine ladder.
  Naming a regular thread after the sweep does not change its tier.
- **Private Bot fallback ignores the chosen class for ungraded models.** The lower-class pass over
  company compute counts a model nothing grades as the tier's class (`pinnedClass`), the same rule
  the dispatch-time cost gate applies. This does not add models outside the chosen ladder or
  permit automatic premium company compute; when no eligible model remains, the turn is refused.
- **Which threads follow a class set for the bot (Erick, 2026-10-13).** Putting the bot on a class
  or on Automatic (`setEngineTier` with `modelClass`, a class or null, or with `enginePin: false`:
  bot settings, "Thread + bot default", Reset to default, rebalance) hands every thread to the bot's
  mode, its own thread class cleared, except threads whose model a person picked by hand. A busy
  thread is handed over too and follows from its next turn (its running turn keeps its plan). A
  pick by hand is the private `TaskRecord.modelPicked`: set when a person chooses the thread's
  model with "Only this thread" (`switchTaskModel` without `updateBotDefault`), cleared by a class
  for that thread, by Reset to default from it, and by making its model the bot's default. A tier
  change alone still hands over only idle threads on the previous default. Migration, once per bot
  (`BotRecord.modelPicksMarked`, set on every new bot): a saved thread whose model differs from the
  bot's default and that is not Atomic's to choose (no `modelAuto`) counts as picked by hand. It is
  conservative on purpose: a thread a default change left behind on the old model is kept as it was
  rather than moved, and a person can hand it back with a class or Reset to default.
- **API.** `GET /api/bots/:id/model-classes?threadId=` (paired clients too) lists each class with the
  engine and model its ladder would pick for this bot now, with the same refusals a turn applies,
  and the bot's and thread's modes; `disabled` on hosted workspaces. `PATCH
  /api/bots/:id/tasks/:threadId` with `{ modelClass, updateBotDefault? }` (a class, or null for
  Automatic) sets it for the thread, or the thread and the bot, and moves the idle thread at once to
  the subscription that class picks so the chip shows the class before the next turn. `PATCH
  /api/bots/:id` takes `modelClass` too (never with `enginePin: true` or a model).
- **Surfaces.** The desktop model menu (chat chip and bot settings, macOS and Windows alike) lists
  Automatic and the four classes with the model each runs now, under the same "Only this thread" or
  "Thread + bot default" scope as a model pick. The iPhone chat's class chip opens the same choice
  for the thread, with a submenu for the bot's default.
- **Orchestrator default.** A new or reset Orchestrator uses Reposado with
  `Claude (claude-sonnet-5)` first, through the company Claude subscription. It falls through the
  remaining subscription and key bands normally when that route is unavailable.

## Allow free models (2026-11-03, revised 2026-12-29)

Spec: `docs/specs/free-models-in-auto`. With **Allow free models** on
(`engineTiers.includeFree`, off by default), Atomic Engine (Auto) uses the free
accounts a person added (OpenRouter, Google AI Studio, Groq, Cerebras, NVIDIA
NIM, Pollinations) after every subscription and local model and before any
pay-per-use key: subscription, local, free, key. A free model can also be
picked by hand at any time, whatever the switch says.

Between 0.1.238 and 0.2.7 the switch saved but routing ignored it. That was a
misreading of "free becomes available only if the user chooses to": turning the
switch on is the choice (Erick, 2026-12-29).

- **One tap.** The switch is in Settings > AI & accounts > Classes & failover,
  in the class menu under Atomic Engine (Auto), and in the iPhone class menu.
  No confirmation. Each place carries the one training warning.
- **No extra guards.** A free turn has the same memory, context and tools as any
  other, client-data bots included, and can run the PAW (Personal Artificial Workflows) setup interview. What an
  engine cannot do still counts: free accounts have no workspace file tools, so
  engineering and repository bots pass them over.
- **Which model.** The best graded model the account lists, class by class
  (`server/failover-extras.ts`). With none graded and no model set, the first
  listed model that can hold a conversation (`listedDefault`), because some
  providers list embedding or safety models first.
- **Label.** The chat's engine name ends in "free" while a free model serves
  the thread, and the failover banner and incident text say "· free".
- **Spending.** A free turn is not pay-per-use: it opens no notice and is not
  counted. With "Use local models (free)" chosen, a local model still goes first.
- **Private Bot.** It uses free accounts too, after its own subscriptions, local
  models and company subscriptions, and before company keys.
- **Not covered.** Primary Bot sweeps do not use the free band.
- **Limits.** Free tiers cap prompt size. Pollinations' anonymous tier refuses
  more than 16,000 characters, tools included (checked 2026-12-29), so a full
  Atomic turn does not fit; the turn moves on.
- **Test.** `server/free-fallback.e2e.test.ts` drives the real server with fake
  Claude and a local OpenAI-compatible free-tier fixture, with the switch off
  and on.

## Related

- `server/harness-import/engine-policy.ts`: subscription-first choice used by the Grok Bot import
  and by `create_bot`.
- `server/drivers/retry.ts`: transient versus terminal classification.
- `docs/chibitek/README.md`: engines section.

## Verify the model that served a turn

Open **Model details** beside the conversation's model picker. Choose a date range
or refresh to inspect the current, latest, and previous turns. The panel refreshes
while open and preserves the class and model expected when each turn began.

The evidence label matters:

- **response-reported**: the provider response named this model.
- **session-reported**: the engine named its session model; this does not confirm
  every response in that session.
- **requested-only**: Atomic requested this model, without provider confirmation.
- **unknown**: no usable identity was reported.

History keeps retries and fallback attempts together under one logical turn. It
records model and response identifiers, never prompts or answers. Metrics count
observable response calls, confirmation coverage, exact-name mismatches among
confirmed comparable calls, and turns with fallback. Model aliases and dated
versions can differ without a routing fault. Engines that hide individual model
calls cannot provide a complete call count. Existing fallback incidents continue
independently of this history.

History begins when this feature runs; older conversations cannot be retroactively
confirmed. Codex currently supplies session evidence. Claude native responses and
OpenAI-compatible JSON/streaming responses can supply response evidence. An
incomplete-history notice means a write/read failed or an unfinished turn survived
a server restart. These records establish provider-reported identity, not an
independent attestation of the provider's internal routing.

## Chibi is in the Plata class by default (2026-12-15)

Erick, 2026-12-15: "Atomic on Mac and ALL others, Chibi by default needs to be in the Plata class using
the best models rated the users subscriptions - As Atomic Engine of course which has rules and matrix
and fall back code for this."

- **The class is Chibi's own.** Until now Chibi's default was Automatic (the Orchestrator tier's class,
  Plata unless a person changed it in Settings). Chibi is now put in the Plata class itself
  (`CHIBI_DEFAULT_CLASS`, `shared/engine-tiers.ts`), so the model picker shows Plata checked and Chibi stays
  Plata if the Orchestrator tier is later set to another class.
- **Same engine, same rules.** While the Orchestrator asks for Plata (its default, and the reset below
  puts it back), Plata's ladder for Chibi is the Orchestrator's own (`ladderForClass`): Atomic Engine (Auto)
  first, which runs each subscription's best Plata model and walks the class across every subscription
  before it drops one ("Atomic Engine picks by class" below), then Claude Opus 5
  (`CHIBI_DEFAULT_RUNG`), then the graded Plata models, then the usual failover. Nothing about the matrix,
  grading or failover changed.
- **Every install, once.** `CHIBI_DEFAULTS_VERSION` is 3, so `applyChibiDefaults` puts every existing
  Chibi back on the default once more: Orchestrator tier edits dropped, Chibi in Plata on Atomic Engine
  (Auto) when it is ready (else its Claude default, else the nearest graded model), and every thread of
  its following Chibi again (`setEngineTier` `followThreads`). A new Chibi is made in Plata
  (`ensureBuiltinChibi`). A class, model or Automatic a person picks afterwards holds.
- **Not hosted workspaces.** Where models are chosen centrally (hosted models) Chibi gets no class, as before.
- **Platforms.** This is the desktop server, the same code on macOS and Windows; the iPhone and iPad app
  shows the class the paired computer reports. "This iPhone" mode (Chibitek-hosted chat, own keys,
  on-device models) has no Atomic Engine and is unchanged.

## Every bot on Atomic Engine, and a turn that keeps going (2026-12-23)

Erick, 2026-12-23: turns kept stopping instead of moving on, keys he added were not used, and Claude
Fable 5.2 was not graded at the top. "If it fails for any reason, just go to the next one."

- **Every bot, once.** `applyBotEngineDefaults` (`server/bot-engine-defaults.ts`) puts every bot an
  install already has on Automatic with Atomic Engine (Auto), on the first start where that engine is
  ready. Left alone: Chibi, subscription bots, Private Bots, and bots on a model this computer serves.
  Threads follow the same rule (Erick, 2026-12-24): one with its own model or class goes back to its
  bot's class, unless its model runs on this computer. What it replaced, bots and threads, is kept in
  `DATA_DIR/bot-engine-defaults.json`.
  Raise `BOT_ENGINE_DEFAULTS_VERSION` to apply it again.
- **Engineering asks for Plata** (`DEFAULT_TIER_CLASSES`), on Atomic Engine (Auto). The same update
  drops a saved Engineering ladder and class, and moves a bot named or titled for engineering from the
  Writing tier to Engineering.
- **Atomic Engine is told the turn's class.** `SendTurnInput.engineClass` reaches the engine's process
  (`listAccountsForClass`), so each account starts on its model in that class. It always used the
  Orchestrator's class before.
- **A failure rules out only what failed.** `server/tried-routes.ts`: one provider or one model on an
  engine that has several, the whole engine otherwise. Before, one Hermes provider's error lost the
  turn every other plan and key set up in Hermes. A turn that starts on a resting model follows the same
  rule (`restingRoute`).
- **The next engine is told which actions were refused.** The note it gets no longer lists them as done.
- **A short rate limit moves the turn on** once the driver's own retries are spent, instead of ending
  it (2026-11-08 to 2026-12-23). With "Ask before switching" it still stops. With nothing else free it
  says so.
- **Keys inside Hermes join the key band** without a rung naming them, one model a class from each key
  (`server/failover-extras.ts`). Pay-per-use still asks once, and still comes last: another account at
  the same company is now tried before a paid key at a different one.
- **A ChatGPT account runs its own models.** A step that names no model used Codex's default from the
  person's `config.toml`, which could be an Ollama model Codex then refused (`accountModel`).
- **A saved ladder no longer hides the rest of its class.** Failover walks the saved rungs first, then
  the class's other models.
- **A tool that failed no longer fails the answer** on OpenAI-compatible accounts. The tool's row shows
  the failure. A tool the person denied still ends the turn as `tool_error`.
- **A newer Artificial Analysis index** that shares too few models with the bundled scores to be put on
  their scale is refused, and the last good rows stay (`incomparableIndex`).

## Atomic Engine (Auto) is the default (2026-11-15)

Erick, 2026-11-15: Chibi and new bots default to Atomic Engine (Auto). This replaces the 2026-10-13
rule that Chibi runs on Claude; Claude is now Chibi's fallback under it.

- **Every ladder starts with it.** `ATOMIC_AUTO_RUNG` (`shared/engine-tiers.ts`,
  `{ engine: "atomic-engine", model: "atomic/auto" }`) is the first rung of every tier's hand-written
  ladder (`DEFAULT_LADDERS`) and generated ladder (`generateLadders`, one more pinned rung). It carries
  no class: the engine picks its own model (subscriptions first, then local models, then pay per use)
  and fails over by itself. A ladder a person edited keeps their rungs in their order, behind it:
  `atomicAutoFirst` (`shared/engine-tiers.ts`) puts the rung first when the ladder is read
  (`engineTierLadders`, so a turn, Settings and the rebalance preview agree) and when it is saved
  (`withLadder`), moving it up if the ladder names it lower and never repeating it (2026-12-23:
  ladders saved before 2026-11-15 had replaced the default whole, so their bots never started on
  Atomic Engine). An Atomic Engine rung on one named model is another rung and stays where it is.
  A pinned bot walks no ladder and is not touched.
- **Chibi.** `chibiDefaultSelection` puts Chibi on Atomic Engine (Auto) when that engine is available,
  signed in, allowed and lists `atomic/auto`; otherwise on its Claude default as below.
  `CHIBI_DEFAULTS_VERSION` was 2 (3 since 2026-12-15, above), so every install's Chibi is put back on the default once more
  (Automatic, the Orchestrator's own class and generated ladder, every thread following), whatever it
  was set to.
- **New bots.** With no saved workspace default, `selectDefaultModelSelection` makes a new bot on
  Atomic Engine (Auto) when it is ready and allowed; otherwise as before (Claude first). A saved
  workspace default still wins: it is a person's choice. New bots are Automatic, so their turns walk
  their tier's ladder, which Atomic Engine (Auto) leads.
- **Without Atomic Engine** (not installed, signed out, refused by the organisation, or resting), the
  next rungs run exactly as before.
- **Engineering included (Erick, 2026-11-16).** Engineering bots also start on Atomic Engine (Auto)
  and may end a turn on a local model inside the engine (after the engine's subscriptions; the
  engine started at the Orchestrator's class until 2026-12-23, now at the class the turn asks for). Atomic's own remaining rungs still
  pass over an unnamed local model for Engineering, as before.

## Chibi's Claude fallback (2026-11-13)

Without Atomic Engine, Chibi is Automatic, at Plata, starting on Claude Opus 5 (Claude Sonnet 5.5 until 2026-11-15; see "Claude Sonnet 5.5 is Reposado" below). That rung (`CHIBI_DEFAULT_RUNG`,
`shared/engine-tiers.ts`) follows Atomic Engine (Auto) on the Orchestrator's ladder, hand-written or
generated, and Chibi is made on it when Atomic Engine is not ready and a Claude account is signed in. The rest of the ladder is the failover order, as before.

An install without a Claude account (Gemini through Google Workspace only, ChatGPT only, one API key,
a local model) is never left without a model: Chibi is put on the model it does have that grades
nearest, class by class in ladder order (Plata, then Reposado, then Mezcal, then Añejo, where graded
local models sit). With nothing graded ready it keeps any working engine. At turn time the ladder and
local mode still apply as they always did.

Installs had drifted apart, so an update puts every existing Chibi back on this default once
(`server/chibi-defaults.ts`): the Orchestrator tier's own ladder and class edits are dropped, Chibi's
pin or class is cleared, its model is set to the default when the account is here, and every thread of
its follows it again. The version applied is recorded in `DATA_DIR/chibi-defaults.json`. A change a
person makes afterwards holds. To move every install to a new default, change the rung and raise
`CHIBI_DEFAULTS_VERSION`.

## One account per provider rung unless a person chooses "Any account" (2026-11-13)

A rung that names a provider (a driver kind) uses one subscription account of it: the account the bot
is already on, else the first signed in that the turn is allowed to use (`rungAccounts`,
`shared/engine-tiers.ts`). When that account is resting or signed out the rung is passed over; the
turn does not move to the provider's other accounts. A person can set a rung to **Any account** in
Settings > AI & accounts > Classes & failover (`anyAccount: true` on the rung), and only then may it
use every subscription account of the provider. Generated and hand-written ladders never set it.
API keys are unchanged: they still join the end of every ladder by themselves, after every subscription.

## Atomic Engine defaults (Erick, 2026-11-15)

Erick's design: Atomic Engine picks the class automatically, uses subscriptions first, does not
assume every API key is billed by the token, falls back on its own, and uses local models when
they are there (after subscriptions, before pay-per-use keys). Built as a series of draft PRs into
`Dev_Erick`; each adds its part below.

### Plan terms (PR 1)

`Billing` (`subscription`, `payPerUse`, `free`) stays the band a ladder walks. Each provider now
also has plan terms (`PlanTerms` and `planTerms()` in `shared/provider-accounts.ts`):

| Terms | Meaning | Band |
| --- | --- | --- |
| `signIn` | A subscription used by signing in (Claude, ChatGPT, Grok, ...) | subscription |
| `flatPlan` | A flat plan used through a plan key, hard limits, no overage (Qwen Coding Plan, MiniMax M Plan) | subscription |
| `includedCredit` | A monthly plan with an included credit. Unused credit `expires` (use it or lose it) or `rollsOver`; past it, use is billed (`overage`) or `stops` | subscription while credit is left; `overage` plans move to pay per use once it is gone (`billingWithCredit`) |
| `perToken` | A plain API key | pay per use |
| `free` | A permanent free tier | free |

Ollama Cloud (Free, Pro, Max and Team) is `includedCredit`, unused credit expires, overage billed.
Settings > AI & accounts says so on the Ollama card and key row. Failover does not read the terms
yet.

### Ollama Team's monthly credit (PR 2)

Ollama Team includes $1,000 of credit a month. Unused credit is lost at month end, and use past it
is billed by Ollama (Erick, 2026-11-15). Any Ollama account, or the main Ollama key, can carry an
included monthly credit (`planCreditUsd` on its engine entry). Settings > AI & accounts has a one-tap
"Ollama Team ($1,000)" button and a "Set credit" field for other figures. Atomic counts the reported
or estimated cost of this calendar month's turns on that account (UTC month, the same usage ledger
the spend cap reads; `server/plan-credit.ts`). While credit is left the account is a subscription.
Once it is used up, the account walks with the pay-per-use keys (`billingWithCredit`), so the
one-time pay-per-use notice opens before any overage is spent. Nothing carries over to the next
month. Ollama publishes no per-person usage endpoint (only `scope=team` on `GET /api/usage` for team
admins), so the figure is Atomic's own count, not Ollama's bill. Without a figure the account is a
subscription as before.

### Nous Research API keys are a subscription (PR 3)

A Nous Portal API key counts as the person's Nous subscription, not pay per use (Erick,
2026-11-15). This reverses the 2026-11-13 reading of Portal's terms in `shared/provider-accounts.ts`.
The key walks with the subscriptions in every ladder, and the Settings card and key row say it
counts toward the Nous Portal subscription. Atomic Engine now gets the key in
`ATOMIC_ENGINE_ACCOUNTS` as an `api-key` account on the engine's new `nous-api` provider (the Portal
endpoint with a plain key; chibitek/atomic-engine "Add nous-api"). The engine's `nous` provider stays
the device-code login, because it mints agent keys from OAuth and cannot take a plain key. On
Hermes and Atomic Engine, a `nous-api:` model is a flat plan, like `nous:`.

### Every flat plan key reaches Atomic Engine (PR 4)

Atomic Engine's managed accounts (`ATOMIC_ENGINE_ACCOUNTS`) now carry every flat-price plan key Atomic
knows: Ollama Cloud, Qwen Coding Plan, MiniMax M Plan (engine `minimax`, model MiniMax-M3), Z.ai GLM
Coding Plan (engine `zai`, on the Coding Plan endpoint), OpenCode Go (engine `opencode-go`), and Nous
Portal (engine `nous-api`). Company and personal stay apart, and pay-per-use keys are still never
passed, so Atomic's one-time notice stays the only billing prompt. OpenCode Go lists its models live,
so without a model set on the account it's in the engine's pool but isn't a fallback step. The Grok
and Kimi Code sign-ins aren't passed yet because the engine can't read those CLIs' login stores. That
needs new account kinds in chibitek/atomic-engine.

### Claude Sonnet 5.5 is Reposado, not Plata (2026-11-15)

Chibi's default rung said "Plata, starting on Claude Sonnet 5.5", but nothing graded Sonnet 5.5 as Plata:

- **Weekly Perplexity report (`atomic-classes`):** never published. The rankings URL in
  `server/model-levels/chibitek-rankings.ts` still returns `NoSuchKey` (checked 2026-11-15), so no week
  grades any model.
- **Atomic's catalog and bundled baselines:** no Sonnet 5.5 row. `aliases.ts` has no entry, `aa-baseline.ts`
  was recorded before its release, and LMArena's `baseline.ts` doesn't list it. Atomic would grade it Añejo
  by default. The rung's own `modelClass: "Plata"` was the only thing calling it Plata.
- **Artificial Analysis Intelligence Index v4.3.2** (the scale the bundled baseline and the bands use; read
  via BenchLeader's copy, 2026-11-15): low 35.9, medium 40.8, high 46.8, xhigh 51.9, max 56. By Atomic's rule
  (the mean of medium and high) that's **43.8, Reposado**, just under Plata's 44. On AA's newer Index v5.0.1
  it's medium 30.8, high 41.5 (36.2), which is Añejo on the current bands. Those bands were set on v4.3.2, so
  a live AA fetch after AA's 2026-10-27 switch to v5 graded every model lower. Fixed 2026-11-22 (see below).

So Chibi keeps its Plata class and Claude-first start, on Claude's Plata model: **Claude Opus 5** (bundled AA
medium 44.8, high 48.1: 46.5). Atomic Engine's Claude failover model (`FAILOVER_MODEL.anthropic`) follows
that rung, instead of the engine's old default Claude Sonnet 5, which Atomic grades Añejo (29.9). Picking
each account's model by class inside the engine is PR 5. `CHIBI_DEFAULTS_VERSION` isn't raised here, so
existing Chibis aren't reset. PR 8 moves Chibi to Atomic Engine (Auto) and raises it once.

### Atomic Engine picks by class (PR 5)

When Atomic starts Atomic Engine, it no longer gives each account one fixed model. Each managed account
runs its best model in the class asked for, or in the nearest class in Atomic's failover order (the
classes below, then above), taken from Atomic's graded models in ladder order
(`server/atomic-engine-classes.ts`). The accounts are then ordered by that class, so the engine's own
fallback chain walks the asked class across every subscription before it drops a class, just like
Atomic's ladders. Within a class, the kind order (Claude, ChatGPT, plan keys) and the order accounts were
added still hold. The asked class is the Orchestrator's (Plata by default), because the engine starts
once per launch and Chibi is its first user (PR 8).

Class picks cover Claude, ChatGPT (Codex), Ollama Cloud and MiniMax. An OpenAI-compatible plan key
(Qwen, Z.ai, Nous) shares its graded runs with other hosts, so it keeps its plan's own model. An account
Atomic can't grade comes after the graded ones.

`atomicEngine` now has harness weight 0.9, the same as `hermesAgent`. It used to fall to the unknown
weight 0.6, which ranked its rungs below Hermes inside a class. The weekly document's `harnesses` block
still overrides it.

### Local models on Atomic Engine's automatic chain (PR 6)

When Ollama, LM Studio, oMLX, EXO or Unsloth is running on this computer, Atomic Engine now uses it
after every subscription and before Atomic's pay-per-use notice (Erick, 2026-11-15). Atomic already
probes those hosts to list the engine's models. The latest probe is kept
(`server/atomic-engine-local.ts`), and each host that answered becomes one `local` account at the end of
the engine's manifest: provider `custom`, the host's base URL, and one model: the local-model picker's
choice for that host (the largest that fits memory, see "The model" above; it was one the host had
loaded, else the first it listed, until 2026-12-01). The picker only sees models the engine's catalog
lists, so one Hermes would refuse for its context is never picked. An Ollama `:cloud` model is the
Ollama Cloud plan and stays with that subscription.
"Use cloud when best" (Erick, 2026-12-01), read simply: the chain names a local rung only when a local
model fits the budget, so otherwise the chain ends at the subscriptions and the engine moves on to
Atomic's pay-per-use notice, the existing cloud rung. No cloud provider is added. Local mode (the
user chose local) never reads the chain and stays strictly local, with no cloud fallback.
The host's key (usually a fixed placeholder; Unsloth's token) reaches only the engine's environment.
The engine side is chibitek/atomic-engine `Dev_Erick-local-accounts` (the `local` account kind).
`omlx`, `exo` and `unsloth` now count as local in `LOCAL_PROVIDERS` and in the engine's overlay.

Atomic's own remaining rungs still pass over an unnamed local model for Engineering. Engineering
starts on Atomic Engine (Auto), though, and the engine's chain may end that turn on a local model
(Erick, 2026-11-16; it starts at the Orchestrator's class, PR 5). Apple Intelligence isn't an
OpenAI-compatible host Atomic probes, so it isn't on the chain.

### One picker choice: Atomic Engine (Auto), and Allow free models (2026-11-15)

Automatic and Atomic Engine's own Auto are one choice (Erick, 2026-11-15). In Atomic's picker it's the top
row of the class menu, **Atomic Engine (Auto)**, with the tier's class and the model it would run now
("Plata: Chibitek Team · mimo-v2.6-pro"). The short form "Atomic Engine Auto" is used only where space is
tight (the Rebalance table). The Atomic Engine name is never dropped. Atomic Engine's own catalog row is now
`atomic/auto` (it was `agent-default`, which still means the same thing; `shared/atomic-auto.ts`). Picking
that row anywhere puts the bot or thread on Atomic Engine (Auto), the same as the class menu's top row, not
on a pin. `atomic/auto` is the id other harnesses see (PR 7).

**Allow free models** sits right under it. It's the same setting as Settings > AI & accounts > Classes &
failover (`engineTiers.includeFree`). See "Allow free models" above for the order and what it covers.

### Atomic Engine from Claude Code and Codex: agent and `atomic/auto` (PR 7, 2026-11-15)

From Claude Code and Codex, Atomic Engine is both an agent and a model (`docs/chibitek/model-source.md`).
As an agent, the connected-assistant MCP tool `atomic_engine` hands a task to Chibi, or to a named bot
on Atomic Engine (Auto). It returns the reply, and approvals stay in Atomic. Codex is now a "Code
editors" row in Settings → Connected assistants: Connect writes `[mcp_servers.atomic]` to
`~/.codex/config.toml`. As a model, `atomic/auto` is served at `127.0.0.1:8799/api/v1`, and only with a
connected assistant's token. The first release passes calls through to the local Ollama daemon
(Ollama Teams `:cloud` models first, in Erick's locked order, then local models), and it fails over
before the first byte. Claude and ChatGPT sign-ins never sit behind the gateway; they're reachable
through `atomic_engine`.

## Reliability review (2026-11-22)

Erick: "If it fails for any reason, just go to the next one." Over two days there were 250 engine
switches and 18 hard stops, every stop the line "This turn stopped after two engines failed". No
pay-per-use episode had run a single turn on a key. What changed in the failover core:

- **No try cap.** `triesSpent` is a loop guard only (`MAX_ENGINES_WALKED`, 24). Setup failures and
  sign-in failures no longer need their own exemption, since nothing is counted.
- **A limit on one model rests that model.** Claude's "You've hit your Fable limit ... Switch to another
  model" used to rest the whole account until the stated reset, taking Opus and Sonnet with it. The rest
  is now scoped `model:<id>` when the word before "limit" is part of the model's id
  (`limitedModelScope`). A failure before the prompt was accepted (`setup`) rests the whole engine,
  never one provider of it (`failureRestScope`, `server/injected-model-rest.ts`).
- **A repeating provider error benches the engine for longer.** The breaker's cap is 2 hours, up from
  15 minutes.
- **"Keep going" holds until a subscription answers.** A pay-per-use episode a person approved used to
  end when any turn was merely placed on a subscription, so the approval was gone seconds later. It
  now ends when a subscription finishes a turn (`subscriptionAnswered`, called from `noteEngineBack`).
  An episode nobody approved still ends on placement.
- **Saving a ladder or a class keeps the other settings.** `withLadder` and `withTierClass` rebuilt
  `engineTiers` from ladders and classes alone, which erased `connectionRunOut` and `includeFree`.
- **A key that shares a driver with a rung runs its own default** when the rung names a model it does
  not offer, instead of being skipped as "no-model".
- **The paid-key ask comes before an engine's raw error** when a paused key is the one way left.

Not done here: the "Keep going" button does not retry the stopped turn. (Tries keyed by provider and
model, and Hermes per-token models in the key band, came on 2026-12-23, above.)

### Classes on AA's newer index, and free models after every subscription (2026-11-22)

Two bugs Erick hit in Classes and the free chain:

- **A live Artificial Analysis fetch graded every model low.** AA moved its Intelligence Index from
  v4.3.2 to v5 on 2026-10-27, and v5 scores the same model lower (Claude Sonnet 5.5 medium 40.8 on
  v4.3.2, 30.8 on v5). The bands (Mezcal 50, Plata 44, Reposado 38) and the bundled baseline are on
  v4.3.2, so anyone with an AA key saw frontier models drop a class or two. A fetch is now put back on
  the baseline's scale before it is banded (`server/model-levels/aa-scale.ts`): a straight-line fit
  over the rows both list (same AA id, else the same slug), used only with at least 8 shared rows and
  a mean gap of 1 point or more. A fetch already on the baseline's scale is left as it is. Settings >
  Model classes says when scores were converted, and `GET /api/model-levels` reports the fit under
  `artificialAnalysis.scale`.
- **A free model could start a turn while a subscription was ready.** The ladder's own walk
  (`resolveLadder`) sees only the subscriptions a ladder names, and orders free models by the order
  their accounts were added. The turn widened to every subscription only when that walk landed on a
  key, so a free pick stuck, even with another subscription ready, and in any class. Now a free pick
  widens too (`server/ladder-pick.ts`): a subscription anywhere wins, then free models in class
  order (the turn's class, then below, then above), then pay-per-use.

Ordering inside a class still follows the weekly Chibitek ranking first. That document has never been
published (the URL still answers `NoSuchKey`, checked 2026-11-22), so every class falls back to
cheapest per task. Settings > Model classes now says which order is in use. Publishing the first
week's document is Erick's call.

### The weekly rankings document, built from live sources (2026-11-22)

`pnpm rankings:build` (`scripts/model-rankings.ts`, logic in `server/model-levels/rankings-build.ts`)
builds the `atomic-classes` document from the same public sources Atomic grades from: Artificial
Analysis (live with `--aa-key`, else the bundled rows, dated) and the LMArena boards (always live).
A model's class is its Artificial Analysis score on the bands, else its LMArena grade; its rank
inside the class is that score, highest first, then LMArena percentile. Every row carries its basis
(`aaIntelligence`, `lmarenaPercentile`, source and date) and the document lists its sources. The
script refuses a document Atomic's own parser would not accept whole, and writes it to
`docs/chibitek/rankings/model-rankings-<week>.json`. `--publish` uploads it to the exact object the
app reads, with the release feed upload key (`ATOMIC_FEED_UPLOAD_KEY`, else 1Password). The first
week (2026-11-22) was built keyless and not published: 1Password wasn't signed in on the build
machine, and publishing changes class order for every install, so it waits for Erick.

### Pollinations: a free model with no key or sign-up (2026-11-22)

Erick asked for a free option that needs no account. Pollinations' anonymous tier
(`https://text.pollinations.ai/openai`, model `openai-fast`) answers with no key, streams and calls
tools. It serves one small model, gpt-oss-20b, which Atomic grades Añejo (the catalog now maps
`openai-fast` to gpt-oss-20b; LMArena rank 246). An identical prompt got an identical cached reply when
checked, so prompts may be stored.

- It's a provider account like the other free tiers (`pollinationsFree`, `keyless: true`), added by
  hand in Settings > AI & accounts > Free. Nothing adds it by default, and Auto uses it only with
  Allow free models on.
- The add form has no key field. It shows the one training warning.
- `config.key` is the fixed placeholder `anonymous`, not a secret.
- It comes last in the free band (`keyless` on the engine candidate sorts it after every other free
  model).

### Recovering incompatible model access (2026-12-01)

Before a direct, routine or room turn is dispatched, an incompatible model selection
uses the same recovery decision as a Chief's team-setup proposal. Atomic first checks
an available, authorized bot default, then the existing model ladder. It preserves
execution grants, account ownership, provider restrictions and computer requirements;
this recovery does not introduce metered spending. No eligible choice produces a plain
message naming the access problem instead of launching the incompatible provider.

A recovered turn uses a temporary selection and keeps existing conversation pins.
The Chief receives the selected model through the existing deduplicated incident path.
Team setup records both the requested and effective model in its proposal/receipt;
confirmation rechecks the effective choice and does not silently replace it again.
The bot default changes only when that setup actually applies. Existing conversations
keep their models and permissions and receive the same preflight check on their next turn.
Workspace-wide grants use the same switch rules in team setup and runtime routing.

Verified in isolated server fixtures on 2026-12-01, plus the shared recovery regression.
This does not classify unusual tone as a model error or add a last-good model registry.

## Release 0.1.238 fallback checks

Automatic local choices must pass the same memory, coding and image-capability checks as local mode.
Unknown or oversized local models are skipped. Engineering and repository bots never fall back to
engines without workspace file tools. (Free providers were excluded here until 2026-12-29.)

### Explicit bulk move

Settings → Engines and tiers has **Move all to Atomic Engine**. Pressing it moves visible, idle company bots that can use Atomic Engine to Auto, retaining each bot’s class. Pinned bots, Private Bot and explicitly chosen chat models stay unchanged. Unavailable or busy bots are reported as skipped. Upgrading never runs this action.

## Who each account is, and Test (2026-12-23)

Erick could not tell which login each of about 35 engines used: three Claude accounts had been
signed out without notice, and a Grok engine reported "usage balance exhausted" while Grok's own
page showed usage left. Three changes, all on the existing account rows in Settings > AI & accounts.

**Who is signed in.** An engine's snapshot carries `account` (`server/contracts.ts`): an email,
else a team or organisation name. Claude and Codex report it through their own status commands.
Grok, Cursor and Gemini now read it from the file their CLI wrote at sign-in
(`server/drivers/account-identity.ts`): display fields only, no network call, never a token.
Engines whose login holds no name (Kimi, Qwen, OpenCode Go, Hermes, Muse, Vibe, Antigravity,
Droid, and every API-key account) show nothing rather than a guess. A rest is filed under that
account (`engineAccount`), so rests on those three engines now say whose they are.

**Test on every row.** `POST /api/engines/:instanceId/test` (`server/routes/engine-test.ts`)
sends the same tiny turn a silent probe sends, through the engine's own adapter on its hidden
probe thread (`server/engine-turn-test.ts`). A pass means the next real turn will work, which the
key check behind the old Test could not promise. A failure shows the reason in the words a rest
uses ("Out of tokens") and then the provider's own, with secrets masked. A signed-out or missing
engine fails without a turn. A bot's token is refused, and so is a hosted workspace.

**A passing Test ends the rest.** Whatever the reason, the engine is back in use at once, and the
rest history says "a test passed" (`endedBy: "test"`). A failed or timed-out Test never changes a
rest. Before this, only a failed sign-in ended early; an engine out of tokens stayed benched after
the plan was fixed.

**The trail.** The server log records each change once: `[accounts] <instance> signed out`,
`[accounts] <instance> signed in as <email>` (`server/account-sign-in-log.ts`), and
`[accounts] <instance> test passed` or `test failed: <reason>`. The state is kept in memory, so
each engine's sign-in is recorded once after a restart. A missing CLI or a failed status check is
not recorded as a sign-out.
