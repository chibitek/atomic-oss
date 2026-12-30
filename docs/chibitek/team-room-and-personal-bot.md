# Team Room and Private Bot: plan and handoff

Status: plan, agreed with Erick Grau on 2026-10-01. Private Bot built for 0.1.122 (see "Private
Bot as built"). Renamed from Personal Bot on 2026-10-02 and made private; see "Private
Bot privacy". Since 0.1.133 the Private Bot and Chibi (only Chibi) can talk to each other; see
"Private Bot and Chibi link". Team Room is planned after it and not built.

Atomic is Chibitek's official AI harness for every staff member (announced 2026-10-02). These two
features are the next step: one gives each person a private bot of their own, the other lets
everyone's Atomic work together.

## 1. Private Bot (next version, 0.1.122)

Promised to all staff in the launch announcement.

What it is:

- Each person can create one Private Bot and give it its own name, persona (instructions) and
  icon. This is the only bot whose identity the person controls. Chibi stays locked as Chief of
  Staff and Primary Bot (`shared/chief-of-staff.ts`, `shared/primary-bot.ts`).
- A personal AI account is optional. Automatic selection prefers the person's own accounts.
  Company Plata, Reposado and Añejo models are allowed without a special notice. Company Mezcal
  requires explicit confirmation of company cost, then continues the original request.

Hard rules (enforced in code, with tests):

1. **Company compute does not grant company connections.** Premium confirmation is scoped to
   one attempt, including failover, and Full Access does not bypass it. Denial, Stop and expiry
   do not dispatch the pending request. Company-engine CLI connectors stay disabled for private turns.
2. **Company and Personal are labels, not walls** (Erick, 2026-10-24, replaces "personal
   subscriptions are never used by company bots"). Accounts marked Personal and every
   subscription account are available to company bots and the Private Bot alike. The Private
   Bot still prefers Personal accounts first. Subscription bots retain their provider/owner
   boundary. See "Account availability, Chibi-only orchestration and no spawning".
3. When personal accounts are unavailable, try company compute before stopping. Local models
   remain opt-in. Personal keys retain their separate pay-per-use consent.
4. The Private Bot does not get company connections by default (Mochii, Nexus, company Google or
   Microsoft accounts). The person may add their own personal accounts to it.
5. Company bots cannot reach the Private Bot, and the Private Bot cannot reach them. The one
   exception is Chibi: while the person's "Let my Private Bot and Chibi talk" is on (the default)
   and the organisation allows it, the Private Bot and Chibi can message each other and hand
   each other work (see "Private Bot and Chibi link", Erick 2026-10-09). The Private Bot is an
   orchestrator like Chibi, but it orchestrates through Chibi only: it never reaches another bot
   directly, and Chibi routes the work to company bots (Erick, 2026-10-24).
7. **The Private Bot never spawns bots** (Erick, 2026-10-24). It cannot create bots, open the
   new-bot interview, plan or change teams, delete bots, or create, manage or post to rooms,
   enforced at the server for every personal bot.
6. On a managed Mac, an Administrator can turn the Private Bot off with an MDM key
   (`PersonalBot: allowed | disabled`, default allowed). It cannot bypass premium company-cost confirmation.

How accounts become "personal": each provider account in Settings > AI & accounts (Subscriptions and API keys) gets an owner
tag, **Company** or **Personal**. Accounts a Chibitek staff member picks from the
wizard's company plans are Company. Accounts the person adds for themselves are Personal unless they
say otherwise. The tag is shown on every account card. It names who owns and pays for the
account; since 2026-10-24 it no longer decides which bots may run on it.

### Private Bot as built (0.1.122)

Branch `personal-bot`. Rules live in `server/personal-bot.ts` (pure, unit tested) and
`shared/personal-bot.ts` (shapes and the plain sentences); `server/index.ts` wires them in.

- **Owner tag.** config.json `personal.engineOwners` maps each engine instance to `company` or
  `personal`, apart from the accounts themselves: tagging never touches how an account's key or
  sign-in is stored. An untagged instance is Company. The company connection (the Chibitek
  gateway and every model the organisation hands out, `managedDesktop.owns`) is always Company
  and locked. `GET /api/engine-owners`, `PUT /api/engine-owners/:instanceId { owner }`; the
  owner rides on every `/api/instances` row (`owner`, `ownerLocked`) and every provider account.
- **Migration.** At the first boot with owners, every existing instance is written as Company
  (`migrateEngineOwners`, `personal.ownersMigratedAt`), once.
- **Wizard.** On a connect screen, a Chibitek company plan (Gemini, Claude, ChatGPT, Ollama for
  staff) is Company, fixed; any other plan asks once, "This is my own personal account" (on by
  default for Chibitek staff adding their own plan, off for everyone else, whose bots would
  otherwise have nothing to run on). The add form in Settings > AI & accounts has the same switch.
- **Creating it.** Sidebar "Create your Private Bot" (while allowed and none exists) and
  Settings > Private Bot: name, persona, colour and an uploaded picture. `POST
  /api/personal-bot`; `personal: true` is accepted nowhere else. Name, persona and icon are edited
  like any bot's (the bot's Identity settings, with the full avatar and mascot picker). Never named
  Chibi, never Chief or Primary Bot, never in a team or room, never moved into Chibi.
- **Engine selection.** Every selection point reads one owner refusal (`engineTierRefusal`,
  skip reason `owner`): turn start, the ladder walk, a pinned bot's stand-in, silent failover, the
  Jev rerun, local placement, the sweep and rebalance (which never lists the Private Bot).
  Manual picks (`PATCH /api/bots/:id`, `/model`, thread switches, `POST /api/bots`, `create_bot`,
  team setup) no longer refuse a company bot on a Personal account (rule 2). `startTurn` also gates private use of
  company Mezcal through the existing approval-card lifecycle before dispatch.
- **Private Bot turns.** Its tier's ladder among personal engines (classes, subscription-first),
  then any personal subscription, then a personal key only after the person chose "Use my key" on
  its own notice (a separate episode, `pay-per-use-personal.json`; the company's notice is never
  opened by it), then a model this Mac serves only with "Use free local AI for my Private Bot"
  (off by default) or the notice's local choice, then company compute. A company pay-per-use key
  the company has not already approved is asked for on the same notice ("Use company key",
  `company: true` on the episode). A yes to a personal key never covers a company one, or the
  reverse, and a pause of the company's keys always wins. Other company Plata and below
  run silently; Mezcal asks before continuing the original turn. Each failover rechecks cost.
- **Connections.** Created with no accounts, MCP servers or peers. Settings >
  Accounts and the MCP servers list mark connections Personal (`personal.connections`); the
  Private Bot mounts only those, company bots never see them.
- **Delegation.** `peerAllowed` and `canContactTeamOf` (`server/peer-roster.ts`) refuse across the
  personal line, so list_bots, ask_bot, delegate_bot, retry, rooms and Chibi's roster and sweep
  never include it, and it reaches no company bot. Since 0.1.133 the link with Chibi is the one
  exception (`privateChibiLinked`, below); retry, rooms, the roster and the sweep still leave it out.
- **MDM.** `PersonalBot: allowed | disabled` (docs/chibitek/mdm/README.md), read by the server
  through `electron/managed-prefs.mjs`. Disabled: creation refused; an existing one is left out of
  `GET /api/bots`, live frames and every route naming it or its threads (404), and runs no turn.
  Nothing is deleted.
- **Usage.** Ledger rows of the Private Bot carry `owner: "personal"`; `GET /api/usage?owner=company`
  leaves them out.
- **iOS.** The bot list shows it with its Personal badge. Creation is desktop-only for now.
- **Tests.** `server/personal-bot.test.ts`, `server/personal-bot.e2e.test.ts` (company Claude and
  personal ChatGPT fakes), `src/components/PersonalBot.test.ts`, `electron/managed-prefs.test.mjs`.

### Private Bot privacy (Erick, 2026-10-02)

Decision: "Personal Bot" is renamed "Private Bot". The sidebar entry reads "Create your Private
Bot", with the hover text: "Your Private Bot is just for you. Your company can't read it, and
nothing you say here is shared with your work bots." Conversations in the Private Bot, while part
of the person's Nexus, are never recognized or mentioned by any other bot. Its memories, chats and
sessions are personal and treated as private.

Updated 2026-10-09: the Private Bot may itself tell Chibi things while the link with Chibi is on
(see "Private Bot and Chibi link"). Its memories, chats and sessions stay private; only what it
chooses to send reaches Chibi.

Internal ids stay as they were (`personal: true`, `/api/personal-bot`, `personalBot.*` i18n keys,
`shared/personal-bot.ts`). The MDM key `PersonalBot` keeps working; `PrivateBot` is accepted as the
same key, and `disabled` wins when both are set.

Where it is enforced in Atomic:

- **Who can see it** (`server/bot-visibility.ts`, `viewerFor` / `privateOwnerFor` in
  `server/index.ts`). The Private Bot, its threads, messages, routines, attachments, search hits,
  exports and live frames are shown only to its owner: the person at this computer, a device they
  paired with a code, or a session signed in with the email it was created under. An admin
  session, a connected assistant (Claude Code, VS Code, the atomic MCP server) and a local service
  (the Slack worker) see every other bot as before, and not this one. Only the owner can create it
  or change its settings.
- **Chibi** (`primaryBotSnapshot`): the Primary Bot's sweep never sees its threads, failures,
  routines or delegations, so Chibi's check-ins never mention it. Its incidents go to the person
  only, never into Chibi's Team incidents thread (`reportIncident`). No Chief can change or delete
  it through a team setup (`server/team-setup-requests.ts`). Rooms, peers and rosters refuse it
  (`server/peer-roster.ts`, rule 5 above). Messages and handoffs between it and Chibi follow the
  link below, and only while it is on.
- **Administrator views**: `/api/usage` shows company usage only to anyone but the owner;
  `/api/decisions`, `/api/decisions.csv` and `/api/admin-activity` leave out its rows.
- **Exports and backups**: a team manifest or package never includes it; a team backup includes it
  only for its owner. Company cloud backups (`electron/company-backups.mjs`) are made with
  `excludePrivateBot`: its record, messages, memory index, workspace folders, attachments, log
  lines and its Nexus key stay on this computer (`server/workspace-backup.ts`). The person's own
  backups keep everything.
- **Diagnostics and feedback**: its words are never written to `server.log` (`[omb-turn]`), and
  the feedback screenshot starts unticked while a Private Bot conversation is on screen.
- **PAW (Personal Artificial Workflows)**: it writes only inside `me/personal/`, never `me/about-me.md`, which work bots read.
- **Nexus** (`server/nexus-memory/`): its outcomes, files and MEMORY.md copy are written to the
  person's Nexus with `memory_scope = 'personal'`.
  Nexus returns personal memories only to calls signed with this computer's Private Bot key
  (`server/private-scope-key.ts`, Ed25519; the trust model is in chibitek/nexus
  `docs/NEXUS_TENANCY.md`, "Private scope (Private Bot)"). Work bots, Administrators, exports,
  Mochii sharing and other people never receive them. The Private Bot may read the person's work
  memories, read only, when "Let my Private Bot read my work memories" is on (the default); it
  never writes to work scope. Every call made for it is signed (`signedClient`); company bots'
  calls never are. The key is registered at start once a Private Bot exists (Nexus trusts the
  first key), and Claude bots are denied the `private_scope_*` tools. While Nexus cannot take the
  key (migration 018 not applied), its writes are still saved as personal (hidden from everyone)
  and it reads work memories only.
- **Company documents**: before a message with an attachment, a long paste or a Mochii or Nexus
  link reaches the Private Bot, the composer asks this computer's server
  (`/api/personal-bot/company-check`, `server/company-document-check.ts`,
  `shared/company-document.ts`) whether it looks like a company document: a company drive or
  shared folder, the work folder (PAW, except `me/personal/`), Mochii or Nexus, the company's
  name or email domain, confidential or client markings, and in HIPAA mode patient data. Nothing
  leaves the computer to decide. If it does, Chibi asks: keep it private, move it to Chibi or
  another work bot, or cancel.

### Share with Chibi (0.1.131)

The owner can hand one Private Bot conversation to Chibi. In the sidebar, a Private Bot thread's
menu (the "..." button or a right click) has **Share with Chibi**. It asks first: "Chibi and anyone
who can see Chibi's chats will see this conversation. Your other private chats and your private
memory stay private." Share or Cancel.

- **What Chibi gets.** A new Chibi thread titled "Shared from <Private Bot name>: <thread title>",
  holding one message: a note that the person shared it from their Private Bot on that date, then
  each of the person's and the Private Bot's messages with its time. Tool calls, cards, screens and
  queued lines are left out; attachments appear by name only, never a path. A very long conversation
  keeps its newest messages and says how many were left out. Secrets are redacted as in other
  copies (`server/private-share.ts`). The app opens the new thread; no Chibi turn starts until the
  person writes there. It is a normal work thread from then on, so it can reach work memory like
  any Chibi thread. That is the point of sharing.
- **What does not change.** The original thread stays in the Private Bot, private. The Private
  Bot's other threads and its personal Nexus memory are not touched.
- **Who can do it.** `POST /api/personal-bot/share-to-chibi { threadId }`, under the Private Bot
  routes: admin scope, and only for the owner (`privateOwnerFor`). A bot's capability token, a
  connected assistant, an Administrator who is not the owner and a client session are refused, and
  so is a thread that is not the Private Bot's. No bot tool or MCP tool reaches it, so the Private
  Bot cannot share by itself and Chibi cannot pull anything. MDM `PersonalBot: disabled` refuses it.
- **Audit.** Each share writes an admin activity row (`visibility.share-to-chibi`) with the new
  Chibi thread id, the source thread id and the message count, never the words. It is written on
  every install, the desktop app included.

Known limits (not closed by this change):

- Bots run with the person's own file access. A company bot with a shell can read another bot's
  folder in the data directory, or call this computer's Atomic server over loopback, which counts
  as the owner. Tool approvals are the control there.
- The monthly spend figure (`server/spend.ts`) still counts the Private Bot's cost toward the
  company spend cap; the usage rows behind it are filtered as above.
- The iPhone app does not show the company-document question yet; it sends as before.

### Private Bot and Chibi link (Erick, 2026-10-09)

Decision: the person's Private Bot and Chibi can talk to each other, both ways, and with no other
bot. It is a per-person setting, on by default, and an Administrator can force it off. This
replaces the full wall of rule 5 and "Private Bot privacy" for this one pair; every other company
bot is still walled off in both directions, and the Private Bot still never joins a team or room.

- **Setting.** Settings > Private Bot > "Let my Private Bot and Chibi talk", on by default
  (config.json `personal.chibiLink`, `PUT /api/personal-bot/settings { chibiLink }`, owner only,
  like `useLocalModels` and `readWorkMemory`). Off: exactly the earlier behaviour (full wall,
  Share with Chibi in the thread menu).
- **MDM.** `PrivateBotChibiLink: allowed | disabled` (docs/chibitek/mdm/README.md), default
  allowed. Disabled turns the link off whatever the person chose, and Settings shows the switch off
  with "Managed by your organization". `PersonalBot` (or `PrivateBot`) `: disabled` still turns
  the Private Bot off entirely, link included.
- **Reach.** One rule, `privateChibiLinked` (`server/personal-bot.ts`): the Private Bot (never a
  subscription bot of a personal account) and the built-in Chibi, while the link is on. It is
  read by `canContactTeamOf` and `peerAllowed` (`server/peer-roster.ts`), so list_bots, name
  resolution, ask_bot, delegate_bot, start_thread, coordinate_bots and the result checks all agree.
  Chibi's list_bots shows the Private Bot by name and id only, never its persona, model or
  description. It is never on Chibi's team roster; Chibi's prompt names it on a line of its own,
  with "its private memory is not yours to search".
- **Not across the link.** Rooms (asks from a room thread are refused, and room prompts never name
  it), Chibi's Primary Bot sweep thread, routines for the other bot, profile and team-setup
  changes, retry_thread, and inherited Full Access (`delegatedFullAccess`): each bot runs a linked
  handoff at its own approval level.
- **Where the words land.** What the Private Bot sends Chibi lands in a Chibi work thread like any
  teammate's message, where anyone who can see Chibi's chats can read it. What Chibi sends lands in
  a Private Bot thread, visible to its owner only. The Private Bot's own threads stay private.
- **Engines.** Each bot runs on its own engines. Since 2026-10-24 a Chibi turn may run on an
  account marked Personal like any company bot (rule 2); a Private Bot turn keeps its personal
  preference and company-cost rules (Mezcal still asks).
- **Privacy that does not change.** Chibi never gets the Private Bot's Nexus signing key or a
  signed client, so `private_scope` memories stay readable only by the Private Bot; it decides what
  to tell Chibi. Chibi's sweep and check-ins (`primaryBotSnapshot`), incidents, company backups
  (`excludePrivateBot`), usage scoping and what other viewers see are as before.
- **Prompts.** With the link on, the Private Bot is told it can reach Chibi (and only Chibi) with
  the agents tools, that what it sends lands in Chibi's work chats, and that it decides what to
  share (`PRIVATE_BOT_LINK_PROMPT`). With it off, it gets the earlier text (`PRIVATE_BOT_PROMPT`).
- **Audit.** Each message or handoff across the link writes an admin activity row
  (`visibility.private-chibi-link`): direction, tool, bot ids, thread ids and the message length,
  never the words.
- **Tests.** `server/personal-bot.test.ts` (reach matrix), `server/personal-bot.e2e.test.ts`
  (ask both ways on the fake engines, setting, MDM, audit, sweep), `server/nexus-memory/nexus-memory.test.ts`,
  `server/routes/personal-bot.test.ts`, `electron/managed-prefs.test.mjs`.

### Account availability, Chibi-only orchestration and no spawning (Erick, 2026-10-24)

Erick's report: Settings > Private Bot said "None yet" for its accounts while Settings > AI &
accounts listed Claude accounts named "Personal" and "GMAIL" and other subscriptions.

- **Why it said None yet.** The line counted only engine instances whose owner tag was
  `personal` (`personalBotView` in `server/index.ts`). The one-time owner migration
  (`migrateEngineOwners`) stamped every account that existed before owners as Company, so a
  Claude account the person had *named* "Personal" was still tagged Company, and subscriptions
  were never counted even though the Private Bot already runs on company compute.
- **Availability rule.** The owner tag is a label, not an access wall. `ownerAllows`
  (`server/personal-bot.ts`) no longer refuses a company bot on a Personal account; the only
  owner rule left is the Private Bot's opt-in to local models. Company bots' candidates
  (`create_bot`, team setup) are no longer filtered to Company. The Private Bot keeps its order:
  Personal accounts, then opted-in local models, then company compute with the Mezcal
  confirmation. Unchanged: subscription bots stay on their own provider and owner, personal
  *connections* (Google, Microsoft, MCP servers marked Personal) stay Private-Bot-only, and its
  pay-per-use keys keep their own consent notice.
- **What Settings shows.** `GET /api/personal-bot` carries `personalAccounts`,
  `subscriptionAccounts` (signed-in subscriptions of either owner, never the company
  connection) and `availableAccounts` (both, each counted once; `privateBotAccounts`). The
  line reads "N it can use: X subscriptions and Y marked Personal. Company and Personal only say
  who owns an account, so company bots can use them too." The owner tag's hover says the same.
- **Chibi-only orchestration.** Reach is unchanged and is the enforcement: `canContactTeamOf`
  and `peerAllowed` (`server/peer-roster.ts`) let the Private Bot reach Chibi through
  `privateChibiLinked` and nothing else, not a company Chief, not a team member, not a
  subscription bot of a personal account, whatever a peers list says. Its link prompt now tells
  it to send work for other bots to Chibi, who routes it. With the link off it reaches no bot.
- **No spawning.** `privateBotInternalRefusal` (`server/personal-bot.ts`) refuses every personal
  bot, before any other check in the `/api/internal/*` preamble, on `create-bot`,
  `bot-interview`, `team-setup-catalog`, `team-setup-requests`, `bot-deletion-requests`,
  `create-room`, `manage-room` and `post-to-room` (403, "The Private Bot doesn't create bots,
  teams or rooms. Ask Chibi, who routes work to company bots."). Its turns also leave those tools
  out of the agents catalog (`OMB_PRIVATE_BOT=1`, `PRIVATE_BOT_HIDDEN_TOOLS`). Before, the
  Private Bot was shown `create_bot`, `start_bot_interview`, `list_team_setup` and the room tools
  like any bot; the routes refused it only because it can never be a Chief.
- **Tests.** `server/personal-bot.test.ts` (owner rule, account counts, reach matrix, spawn
  refusal), `server/drivers/agents-catalog.test.ts` (hidden tools), `server/personal-bot.e2e.test.ts` (company
  bots on a Personal account, failover onto it, the spawn endpoints refused to the Private Bot).

## 2. Team Room (after Private Bot and Stiki sign-in)

Superseded by `team-room-plan.md` (decisions of 2026-10-02: native in Atomic, invite by link,
each person brings their own bots). Kept below for history.

The idea: people in the same company each bring a representative bot into a shared room. Humans
are included.

- **Who represents you:** your own Chibi, labelled with your name ("Chibi · Erick",
  "Chibi · Cristina"). It keeps the brand and already knows your work. The Private Bot never
  joins company rooms.
- **What happens there:** humans talk to each other and to any bot; bots answer for their person
  ("Erick's Chibi, what's the status of the Intercept report?"); bots coordinate with each other
  (finding a meeting time, collecting weekly status, handing off a task).

Rules:

1. Bots speak only when addressed, or when their person asks them to. No bot-to-bot loops.
2. A bot shares only what its person allows (tasks and status yes; email, private notes and
   personal accounts no). Each person sets this.
3. Anything that commits a person (accepting a meeting, promising a date, sharing a file) goes to
   that person for approval first. Bots propose, humans approve.
4. Every exchange is visible to the humans in the room.

What it needs:

- **Stiki sign-in for Atomic** (paused). Requires the Stiki email-trust fix first: decide staff
  and company membership from the verified Google `hd` / Microsoft tenant id, never email text.
- **A shared room service.** Each Atomic runs on its own Mac, so rooms need a small hosted service
  (Chibitek Supabase with realtime). It is Atomic's first cloud component and needs Mochii-level
  security and HIPAA care.
- The iPhone app joins the same rooms.

Cheaper first step: pilot it in **Slack**. Each person's representative joins a Slack channel as
a bot under the same rules. No new chat system; people are already in Slack. Build the native
Team Room if the pilot catches on.

## Order

1. Private Bot (0.1.122).
2. Stiki sign-in for Atomic, after the email-trust fix.
3. Team Room pilot in Slack.
4. Native Team Room in Atomic and the iPhone app.

## Related

- `docs/chibitek/engine-tiers.md`: failover, billing bands, pay-per-use notice, local mode.
- `docs/chibitek/managed-deployment.md` (planned) and `docs/chibitek/mdm/`: Addigy profile keys.
- `docs/chibitek/atomic-team.md`: the existing Team tab.
