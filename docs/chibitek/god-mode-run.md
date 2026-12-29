# GOD MODE run

Erick, 2026-11-22: "GOD MODE MEANS for Atomic - 2 hours, non stop, approve ALL
permissions, bypass permissions, do not ask for anything if there is a way to do
it - work outside the box - your goal in GOD MODE is to finish that task with GOD
and GOAL combined."

A GOD MODE run is GOD MODE and Goal combined, for a fixed time. It needs
workspace GOD MODE on (Settings). The desktop app starts with it on; after it
is turned off, only the desktop app's private port turns it on again.

## Start and stop

The composer's leading control is **Goal** (`ComposerGoalControl`). It covers
both kinds of goal, and every choice sends the command a person could type, as
an ordinary message (`buildGoalCommand` in `shared/personal-goal.ts`, the
inverse of `parseGoalCommand`).

With no goal open, **Goal** opens a form:

| Field | What it sends |
|---|---|
| What is the goal? | The goal text. Whatever is typed in the composer is filled in; Cancel leaves the draft alone |
| How long? No time limit | `/goal --turns N [--done "..."] goal` |
| How long? 1, 2, 4 or 8 h | `/godmode --hours N [--done "..."] goal` |
| How many turns? | `N` for `/goal`, 20 by default, 1 to 1000. Switched off for a timed run: `/godmode` takes no turn limit and goes by the clock |
| Done when (optional) | `--done`, one line. It may hold single or double quotes, not both: the command has no escape for the second kind |

What the server refuses is switched off in the form with the reason beside it:

- The timed lengths need workspace GOD MODE on (Settings). The bot's own Full
  level is not enough: `/godmode` checks the workspace switch.
- A goal cannot start, or resume, while the bot is in a turn.
- A conversation holds one goal. While one is open the control shows that goal
  instead of the form.

While a goal is open the control is a capsule: `Turn 3 of 20` for a goal with
a turn limit, the countdown for a timed run, or the reason it is waiting
(Paused, Needs your input, Blocked, Turn limit reached, Time is up). Clicking
it shows the goal text, the bot's last note and the controls:

| State | Controls |
|---|---|
| Working, turn limit | **Pause goal** (`/goal pause`), **Stop goal** (asks first, `/goal stop`) |
| Paused, needs input, blocked | **Resume goal** (`/goal resume`), **Stop goal** |
| Turn limit reached | **Give it 20 more turns** (`/goal resume --turns N`, up to 1000), **Stop goal** |
| Working, timed run | **Stop goal** (`/godmode stop`, at once), the attempt number, and the log of everything the run approved or decided |
| Timed run, time is up | **Stop goal**. Stop it to start another one |

Nothing is pinned above the composer any more: the goal bar and the GOD MODE
run bar were folded into this control. In a narrow composer the control folds
to its icon and the state stays in the tooltip and the accessible name.

Typing still works: `/godmode [--hours N | --minutes N] [--done "criterion"]
goal`, `/godmode stop`, and `/goal` with `status`, `pause`, `resume`, `stop`.
Sending a message while a goal is working pauses it.

Turning GOD MODE off stops a timed run. A run with time left resumes after an
app restart.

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

## What GOD MODE stops for in your own chats

In the person's own chats GOD MODE is productivity mode: it asks only for what
cannot be undone, spends money or weakens security. `ownChatStop` in
`shared/god-mode-run.ts` is the one rule, for every engine:

- permanent deletes (files outside the project, database rows and tables, delete tools)
- moving money or buying anything
- weakening security (making a repository public, giving Administrator access, turning a protection off)
- RULE #1, local Postgres

Production deploys and force pushes run without asking.

No engine gets its own "never ask" mode, because then nothing could stop. Each
engine asks, and Atomic answers at once unless the rule says stop:

| Engine | How the call reaches the rule |
|---|---|
| Claude | `bypassPermissions` plus a PreToolUse hook (`server/hooks/god-mode-hook.ts`) that answers "ask" for a stop only |
| Codex | `approvalPolicy: untrusted` with the full access sandbox; the driver accepts at once |
| Grok, Cursor, Kimi, Droid, Qwen, Gemini, Antigravity, Vibe, OpenCode, custom ACP | The agent's asking mode; the driver sends what it found (`stop`) and the harness answers |
| Muse Code | `promptUnmatched`; the driver accepts at once |
| Chat-completions engines | Atomic runs the tools itself and checks first |

Two engines are only partly covered. Hermes asks only for commands on its own
dangerous-command list, and Pi asks only when one of its extensions does. What
they do not ask about never reaches Atomic, so no stop applies to it.

## Hard limits that still stop a timed run or a coworker's request

`godModeHardLimit` in `shared/god-mode-run.ts` checks each approval GOD MODE
would make in a timed run, or for a coworker in a staff Channel, using the tool
name and the provider's summary of the call:

- moving money or buying anything (payment, purchase, transfer, refund tools; Stripe charge/payout commands)
- deleting data outside the task (`rm -rf` on `~`, `/`, `..`; `DROP`/`TRUNCATE`; delete/destroy/purge tools). Deleting inside the run's own folder is allowed
- production deploys (`vercel --prod`, `railway up`, `supabase db push`, `pnpm release`, deploy tools)
- force pushes (`--force`, `-f`, `--force-with-lease`, `+refspec`)
- RULE #1, local Postgres (localhost connection strings, `psql -h localhost`, `brew services start postgres`, Postgres containers, `supabase start`)

In the person's own chat and for a coworker, the card stays with the reason.
During a run, the call is refused to the bot with the reason, so it skips that
step and finishes the rest. Both are logged.

Questions from MCP servers (elicitation) and team setup requests still wait for
a person.

## Review

Every decision is in the run's log (shown in the Goal control, kept in
`personal-goals.json`, last 500) and in the decision log (`decisions/`), with
`source: "god-mode-run"` for answered questions and refused calls.
