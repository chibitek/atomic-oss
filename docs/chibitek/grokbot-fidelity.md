# Grok Bot fidelity report

How closely an imported Grok Bot fleet behaves like it did in Grok Bot, what
the importer changed to close the gaps, and what is still different. Written
against Erick's backup of 2026-09-23 (`grokbot-fleet-backup-FULL-2026-09-23`)
after PRs #9 (engines), #11 (memory and skills), #12 (routines and Slack) and
the Chief of Staff merge PR.

## What the backup holds and what arrives

| Item | In the backup | Imported | Why the numbers differ |
|------|---------------|----------|------------------------|
| Bots | 26 bot folders and 1 group room | 25 bots ticked, plus 1 offered | The empty "New Bot" with no instructions is offered unticked. The group room ("COO, CIO, CFO, Chief of Staff") is offered unticked as an Atomic room with Chibi answering. |
| Skills | 31 folders in `workflows/`, 44 built-in | 29 skills ticked, plus 46 offered | The personal skill `make-it-so-memoir-first-draft`, the exact copy `github-skill-surveillance-2` and the 44 built-in Grok Bot skills are offered unticked. Built-in skills were written for Grok Bot's own tools, so some steps may not work in Atomic. |
| Routines | 38 automations | 36 scheduled routines and 2 Slack jobs | Every automation arrives. The 9 that were switched off start unticked. |
| Memory | 24 bots with notes or logs | 24 bots, 66 memory files | Two profiles are longer than Atomic loads each session and one month's log is split into three parts (see Memory). |
| Secrets | 3: two in memory, one in the built-in `site-playbooks-resy` skill | Environment-variable references | Values never leave the backup. |
| Conversation history (when chosen) | 55,624 transcript entries across 25 bots with conversations | 417 archived threads, 53,026 messages; 520 of 685 files copied (245.8 MB) | Spend, feedback and event rows carry no conversation and are skipped; uploads fold into their message. The 165 files not copied are web pages, videos and archives (1.4 GB), types Atomic does not store; each is listed in its thread by name and size. |

## Item by item

| Item | Grok Bot | Atomic after import | Status |
|------|----------|---------------------|--------|
| Persona | `profile.json` description, always in context | The bot's instructions (soul), plus a structured description (job, won't do, voice, wakes when) | Same |
| Tool names in personas | `SendToAgent`, `CreateAgent`, `MessageSubagent` | Rewritten to `delegate_bot`, `create_bot`, `ask_bot`, the tools that do the same job in Atomic | Same behaviour |
| Chief of Staff | "Chief of Staff" bot routes work to the fleet | Merged into the existing Chibi (Atomic HQ): its instructions sit under "From Grok Bot", and Chibi may coordinate the Grok Bot Fleet team. Without an existing Chibi, it becomes Chibi, the fleet's Chief of Staff | Same role, one Chibi |
| Primary Bot | Grok Bot 0.63 "Primary Bot": the person creates one or picks an existing bot as their main agent; it works proactively on Grok Bot's servers and checks in when it needs help | Chibi is always the Primary Bot: no chooser and no second one. A sweep (on start, on wake, and every 30 minutes by default) first runs a free check of Atomic's own state: threads waiting on the person, runs that failed or stalled, handoffs that never started, routines that failed or were skipped, unread reports. Only when something is left that Chibi can unblock does it get one turn, on the cheapest suitable subscription (Routine tier rules, local models in local mode, pay-per-use only after "Keep going"). What it cannot resolve becomes one short check-in in Chibi's main conversation, never during quiet hours and never twice for the same item. Settings > General > Primary Bot (Chibi). Chibi is the only Primary Bot on every install: it is locked in code (`shared/primary-bot.ts`, like the Chief of Staff lock), and every setting, API request, import or bot tool that names another bot is refused. Grok Bot's main agent, when the backup records one (`main-agent.json`), merges into Chibi like the Chief of Staff does: its instructions sit under "From <old name>", its memory, skills, routines and history land on Chibi, and its name and look are dropped. An existing Atomic bot can do the same with "Move into Chibi" in its menu; it is archived, not deleted | Same role, one Chibi, runs locally, costs nothing when all is well |
| Delegation | The hub hands work to specialists by name | Chibi reaches every company bot in every team, including bots made later, with no team grant or peer list (`reachesEveryTeam` in `server/peer-roster.ts`); the Private Bot only through its link, personal subscription bots never, and a bot restricted to other people never. Chibi's roster lists its own and managed teams with each job (markdown stripped) and switched-on skills, then up to 24 other company bots by name, role and id; `list_bots` has all of them. `delegate_bot` assigns, `ask_bot` consults, `create_bot` adds a specialist. Chibi also manages every company bot as if it were each team's Chief (`canManagePeer`): team setup, profile changes, routines for them, room membership (a room still holds only bots that can reach each other's teams), `retry_thread`, the Primary Bot sweep (at most 12 items per turn) and incidents of bots whose team has no Chief. Other Chiefs keep to their own teams | Same, and Chibi now sees skills |
| Engine | One cloud model for every bot | Chibi and new bots default to Atomic Engine (Auto) (Erick, 2026-11-15); without it, each bot gets the first signed-in subscription engine that suits it: research bots on Grok first; others Claude, Codex, Grok, Kimi, MiniMax, GLM (Ollama Cloud), Qwen, Ollama Cloud; pay-per-token last. Changeable per bot in the preview | Better fit per bot |
| Skills | `workflows/` shared by every bot, on | Installed on the bots whose instructions, routines or memory name them (15 of 29 on this backup), the rest on Chibi. Off by default; "Switch the imported skills on" matches Grok Bot | Close. A bot only has the skills it used; Chibi has the rest |
| Skill reference files | `PROCESS.md` and similar beside `SKILL.md` | Appended to `SKILL.md` under "Reference file" headings | Same content |
| Memory | `memory/profile.md` always loaded; monthly logs | Profile becomes `MEMORY.md` (loaded every session). The two profiles over Atomic's 200-line / 24 KB session budget keep their opening in `MEMORY.md` and the whole text in `memory/grokbot-profile.md`. Logs become `memory/grokbot-log-YYYY-MM.md` topic files, read on demand and searchable | Close. Long profiles are read on demand past their opening |
| Delivery destinations | Recorded only in the hand-written `scheduled-comms-handoff` inventory | Noted at the end of each routine's instructions (38 of 38 on this backup) | Same information |
| Recurring jobs without an automation | 4 jobs run by hand or from memory | A `memory/grokbot-recurring-jobs.md` note on the owning bot (all 4 on Chibi), treated as standing duties until the person schedules them | Same duties, not scheduled |
| Scheduled routines | Cron, run in Eastern time on an always-on box | Same cron, `America/New_York` whatever the Mac's zone, paused until switched on | Same schedule; see "Always on" |
| Switched-off jobs | Present, not running | Offered unticked, labelled "Switched off in Grok Bot" | Same |
| Jobs a bot created | Marked untrusted | Imported paused and labelled "Created by a bot, not a person" | Same, with a review prompt |
| Slack jobs | Fired on Slack messages and mentions | Switched-off webhook triggers on their bot, with the job as the prompt | Ready, not live. Needs a public webhook address |
| Avatar | Colour and shape | Mapped; colours and shapes Atomic lacks (violet, cloud and a few others) take the nearest one | Close |
| Title | Empty on 25 of 26 bots | Empty; the roster shows "General assistant" beside the job summary | Same as source |
| Voice | One bot had a `voiceId` | Not carried | Gap |
| Group room | One room of four bots | Offered unticked; ticked, it becomes an Atomic room with the Chief of Staff answering by default | Same, when chosen |
| Conversation history | `store.db` per bot, one continuous transcript | Imported when **Bring conversation history** is ticked: one archived thread per Eastern day with the person and one per peer bot (parts of 2,000 messages), in a "Grok Bot history" project, searchable. Cards become one inert line; secrets become `${ENV}` names; files are copied within the attachment quota and the rest listed by name | Close. Opt-in; the store is opened only when asked |
| Run history | `runs.json` per automation | Not carried | Gap, cosmetic |
| App connections | Grok's own app connections | Each bot gets an explicit MCP list with Mochii and Nexus; the summary lists each app with its Nexus status | Mochii ready; the rest wait on Nexus connectors |

## What still behaves differently

**Always on.** Grok Bot ran in its cloud, so routines fired with Erick's
computer off. Atomic runs routines on this Mac. A run missed while the Mac is
asleep fires once when it wakes, if the delay is under 12 hours, and is marked
missed after that. The always-on server (`always-on-server.md`) closes this.

**Slack.** The two Slack jobs are ready as webhooks but Slack cannot reach a
Mac on a home or office network. They go live once the Mac has a public
webhook address (`OMB_WEBHOOK_PUBLIC_URL`, for example through Tailscale
Funnel) or once the fleet runs on the always-on server.

**New bots Chibi creates.** `create_bot` uses the workspace's default engine
unless Chibi names one. The subscription-first policy applies to imported
bots only.

**Connections.** Apps are connected in Nexus (self-hosted Nango for the
sign-in, Stiki for identity), once per person, and every bot reaches them
through the `nexus` MCP server. Each imported bot gets an explicit MCP server
list with Mochii and Nexus. Mochii works today. GitHub, Google Workspace
(Gmail, Calendar, Drive), Microsoft 365 (Outlook), Slack and Autotask are in
the Nexus catalog but not available yet: connect each once in Nexus,
Settings > Connected Apps, when it ships. Supabase, LinkedIn, YouTube and
HeyGen are not in Nexus yet. Nexus has no Slack events, so the Slack jobs
still need the webhook route above.

**History.** Grok Bot kept one endless conversation per bot; Atomic shows it
as archived day and peer threads. Cards are plain text and the imported
messages start no model turn; replying in one of those threads continues it
in Atomic. The group room's own
transcript is not imported. A thread that was already imported is never
topped up, so importing a newer backup adds only days and peers that were not
there before.

## How this was checked

Every claim above is covered by tests in `server/harness-import/`
(`engine-policy`, `memory`, `routines-slack`, `chief-merge`, `connections`,
`harness-import`) and by the end-to-end test
`server/harness-import-api.e2e.test.ts`, which imports the synthetic fixture
through a real server and reads the bots, skills, routines, webhooks and
memory back. The counts come from a dry-run preview of the real backup, which
reads the allowlisted files only and writes nothing. The history counts come
from a dry run of the history planner on the same backup (no writes, counts
only), assuming an empty attachment store; `server/harness-import/history.test.ts`
and the end-to-end test cover the history import itself.

## The live import

The real import into Erick's running app happens only after he has seen the
preview and said yes. After it: send Chibi one task that belongs to an
imported bot and confirm it arrives through `delegate_bot`, and run one
routine by hand.
