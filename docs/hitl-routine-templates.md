# Human-in-the-loop routine templates

A reusable bundle of four scheduled routine templates. Each one has a bot check
something on a schedule and hand you a short ranked list of options. Nothing is
published, deployed or sent until you approve it.

Find them on the Automations page: **New**, then **Review templates**. Picking a
template opens the routine editor with the name, instructions and schedule
filled in. The routine is saved **paused**, so you can review it, choose the
bot and turn it on when you are ready.

| Template | Default schedule | What it hands you |
|---|---|---|
| Daily source scan | Every day, 09:00 | Fresh findings from your configured sources, ranked |
| Noon improvement options | Every day, 12:00 | 3 ranked improvement options; you pick one |
| Daily SEO and AEO suggestions | Every day, 14:00 | Up to 3 ranked SEO and AEO suggestions |
| Newsletter pre-send review | Weekdays, 07:30 | Up to 3 ranked review decisions before a newsletter goes out |

## Approval gate

- Every template prompt starts with the marker `[HITL approval gate]` and
  tells the bot to prepare drafts and proposals only, end with at most 3
  numbered options, and wait for your explicit approval.
- The marker is also enforced in code. A run snapshots its routine prompt.
  While a run whose snapshot starts with the marker is running or waiting, a
  permission request for an outbound send, publish or deploy is never
  auto-approved, even when the bot has Full access, GOD MODE, a delegated
  grant or an Auto-review allow rule. The approval card stays for you.
  Code: `shared/hitl-routine-templates.ts`, `server/hitl-routine-gate.ts`.

## ADHD-friendly

- At most 3 ranked options per run.
- Any count shown for these templates goes through `badgeText`, so it never
  reads above "10+".

## Limits

- The gate covers permission requests the engine sends to Atomic during the
  run's own task. Work a gated run hands to another bot runs in that bot's
  task, where the usual approval rules apply.
- Detection of outbound actions is by tool name and command text. An engine
  that performs an action without asking for permission is outside the gate;
  the prompt still tells the bot not to.
- Removing the marker line from a routine's instructions turns the code gate
  off for that routine.
- No new tools, connectors or dependencies are used. Sources, sites and the
  newsletter draft are whatever the chosen bot can already reach.
