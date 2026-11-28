# GOD MODE run

Erick, 2026-11-22: "GOD MODE MEANS for Atomic - 2 hours, non stop, approve ALL
permissions, bypass permissions, do not ask for anything if there is a way to do
it - work outside the box - your goal in GOD MODE is to finish that task with GOD
and GOAL combined."

A GOD MODE run is GOD MODE and Goal combined, for a fixed time. It needs
workspace GOD MODE on (Settings), which is still turned on only through the
desktop app's private port.

## Start and stop

- Above the composer, while GOD MODE is on: **Start a GOD MODE run**, type the
  goal, pick 1, 2 (default), 4 or 8 hours, **Start**.
- Or type `/godmode [--hours N | --minutes N] [--done "criterion"] goal`.
- The bar above the composer shows the countdown, the attempt number, **Stop**
  (sends `/godmode stop`), and the log of everything the run approved or decided.
- Turning GOD MODE off stops the run. A run with time left resumes after an app
  restart.

## What used to stop a turn, and what a run does instead

| Stop point | Where | During a run |
|---|---|---|
| Tool and permission cards | `request.opened`, `autoVerdict` | Approved and logged. A run never hands the engine its own Full (`approvalModeForTurn`), so every call reaches the harness, which approves it unless a hard limit applies |
| Bot's own work mode overrides GOD MODE | `godModeCovers` | The run covers the bot anyway |
| Paid-key "Keep going" ask | `placedTurn`, `failoverPick`, `keyBandPausedFor`, `sweepEngineChoice` | Treated as Keep going (`godModeRunOutPolicy`). A pause the person chose still wins |
| Subscription bot locked to its provider | `turnEngineChoice`, `failoverPick`, `engineTierRefusal` "provider" | May move to another engine; logged |
| Bot question (AskUserQuestion) | `request.opened` | Answered: the person is away, pick the best option and keep going |
| Goal `needs-input` | `PersonalGoals.settle` | Answered the same way; the run keeps working |
| Goal `blocked` (3 times ends a goal) | `PersonalGoals.settle` | Never ends; told to work around it |
| Failed turn (engines exhausted, watchdog stall, crash) | goal settle `!ok`, `reportIncident` | Next attempt after a short backoff (5 s doubling, max 60 s); no Chibi check-in |
| Turn that could not start | `PersonalGoalRuntime.run` | Counted as a failed attempt, then retried |
| No progress for 3 turns | `PersonalGoals.settle` | Nudged to change approach, never paused |
| Turn budget (20 by default) | `PersonalGoals.begin` | Time bound instead; 1000 turns is only a loop guard |
| Restart | `PersonalGoals` constructor | Keeps working with its remaining time |

## Hard limits that still stop it

`godModeHardLimit` in `shared/god-mode-run.ts` checks each approval GOD MODE
would make, using the tool name and the provider's summary of the call:

- moving money or buying anything (payment, purchase, transfer, refund tools; Stripe charge/payout commands)
- deleting data outside the task (`rm -rf` on `~`, `/`, `..`; `DROP`/`TRUNCATE`; delete/destroy/purge tools). Deleting inside the run's own folder is allowed
- production deploys (`vercel --prod`, `railway up`, `supabase db push`, `pnpm release`, deploy tools)
- force pushes (`--force`, `-f`, `--force-with-lease`, `+refspec`)
- RULE #1, local Postgres (localhost connection strings, `psql -h localhost`, `brew services start postgres`, Postgres containers, `supabase start`)

Under workspace GOD MODE alone, the card stays for the person with the reason.
During a run, the call is refused to the bot with the reason, so it skips that
step and finishes the rest. Both are logged.

Questions from MCP servers (elicitation) and team setup requests still wait for
a person.

## Review

Every decision is in the run's log (shown in the bar, kept in
`personal-goals.json`, last 500) and in the decision log (`decisions/`), with
`source: "god-mode-run"` for answered questions and refused calls.
