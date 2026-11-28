# Atomic test script

Build under test: Atomic 0.1.86 (installed 2026-09-24, includes the Ollama default).
Time needed: about 30 minutes for Parts A to H. Part I needs the Nexus connectors live.

For each step, mark Pass or Fail. On a Fail, take a screenshot and note the bot and the time.
Send me the list when you are done, and I will work through the failures.

Use one new chat per part so results are easy to find.

---

## Part A. Start up

| # | Do this | Expect | Result |
|---|---|---|---|
| A1 | Open Atomic from Applications. | The workspace opens in under 30 seconds. No "Opening your workspace" hang. | |
| A2 | Open Settings, then About. | Chibitek branding. "Built on OpenMausBot and Hermes Agent" appears only here. | |
| A3 | Look around the main window and Settings. | No "Hermes" or "OpenMausBot" names anywhere outside About. | |

## Part B. Every engine answers

In a new chat, send this to each bot, one at a time:

> Reply in one line: your name and the model you are running on.

| # | Bot | Expect | Result |
|---|---|---|---|
| B1 | Claude | A one-line answer, Claude model | |
| B2 | Codex | A one-line answer, GPT model | |
| B3 | Grok | A one-line answer, Grok model | |
| B4 | Kimi | A one-line answer, Kimi model | |
| B5 | Antigravity | A one-line answer, Gemini model | |
| B6 | pi | A one-line answer, Ollama model | |
| B7 | Ollama Cloud | A one-line answer, kimi-k3 or another Ollama model | |
| B8 | OpenAI-compatible | Answers through Ollama (kimi-k3). It must not ask for any other provider's key. | |
| B9 | Qwen | A one-line answer, Qwen model | |
| B10 | Atomic Engine (Chibi) | A one-line answer, Claude model | |
| B11 | Settings, Engines | Droid shows as not installed. | |

## Part C. Mochii from every bot

Send this to each bot:

> What is due in Mochii this week? Use the Mochii tools, and list title and due date.

| # | Bot | Expect | Result |
|---|---|---|---|
| C1 | Claude | A real list of your tasks with dates | |
| C2 | Codex | Same list | |
| C3 | pi | Same list (this failed on the old build) | |
| C4 | Atomic Engine (Chibi) | Same list (this failed on the old build) | |
| C5 | Kimi | Same list | |
| C6 | Antigravity | Same list | |

New filters check, send to Claude:

> Using Mochii, list my overdue tasks, oldest due date first, limit 5.

| # | Expect | Result |
|---|---|---|
| C7 | 5 or fewer tasks, all overdue, sorted oldest first | |

## Part D. Nexus from every bot

Send to Claude, then pi, then Atomic Engine:

> Search Nexus for "Mochii" and give me the top 3 results with one line each.

| # | Bot | Expect | Result |
|---|---|---|---|
| D1 | Claude | Real Nexus results | |
| D2 | pi | Real Nexus results | |
| D3 | Atomic Engine | Real Nexus results | |

## Part E. Approvals

| # | Do this | Expect | Result |
|---|---|---|---|
| E1 | Ask Claude: "List my Mochii projects." | Runs with no approval card, and shows a note that it was approved as read-only. | |
| E2 | Ask Claude: "Create a Mochii task called Atomic approval test in my Test Project." | An approval card appears before anything is created. Approve it. | |
| E3 | Ask Claude: "Delete the task called Atomic approval test." | An approval card appears. Approve it. The task is gone in Mochii. | |
| E4 | Settings, Plugins, MCP servers, Mochii. Turn off "Skip approval for read-only tools", then repeat E1. | Now E1 shows an approval card. Turn the switch back on. | |

## Part F. Ponytail and the Chibi status skill

| # | Do this | Expect | Result |
|---|---|---|---|
| F1 | Settings, Engines. | "Ponytail minimal-change mode for Claude bots" is on. | |
| F2 | Ask Claude in a repo chat: "Fix the typo in the README title" (pick a real small change). | A small, direct change with no extra refactoring. | |
| F3 | Ask Atomic Engine: "Give me a status update on Mochii." | A structured briefing: overdue, due this week, recent changes. | |

## Part G. Import MCP servers from other tools

| # | Do this | Expect | Result |
|---|---|---|---|
| G1 | Settings, Plugins, MCP servers, "Import from your other AI tools". | Lists servers found in Claude Code, Codex, Cursor and similar tools. | |
| G2 | Look at the list. | Keys and tokens are masked. No secret is readable. | |
| G3 | Import one server you trust. | It appears in the MCP list switched off. Turn it on and ask a bot to use it. | |

## Part H. Delegation and budgets

| # | Do this | Expect | Result |
|---|---|---|---|
| H1 | Ask Atomic Engine: "Delegate this to the Codex bot: list the files in the atomic repo root, then report back." | Chibi hands the job to Codex and returns Codex's answer. | |
| H2 | Ask Atomic Engine: "Use the fast tier to summarize this paragraph: (paste any paragraph)." | A summary. The gateway spend page shows a small charge on your key. | |
| H3 | Gateway spend: https://chibitek-gateway-production.up.railway.app/ui | Spend appears under your key, well under the $20 daily cap. | |

## Part I. Nexus connectors (GitHub through Nango)

Run this part only after I tell you the Nexus connectors are live.

| # | Do this | Expect | Result |
|---|---|---|---|
| I1 | In Nexus Settings, connect your GitHub account. | GitHub consent screen, then "Connected". | |
| I2 | I clear Atomic's saved Nexus login. The next Nexus call opens a browser sign-in. Approve it. | Sign-in completes. The new login includes GitHub read access. | |
| I3 | Ask Claude: "Using Nexus, get my GitHub profile." | Your GitHub name and handle | |
| I4 | Ask pi and Atomic Engine the same. | Same answer from each | |
| I5 | Ask Claude: "Using Nexus, list my GitHub repositories, first 10." | Real repositories | |
| I6 | In Nexus Settings, disconnect GitHub, then repeat I3. | A clear "not connected" message, no data | |
| I7 | Reconnect GitHub in Nexus, then repeat I3. | Works again | |

When I3 to I7 pass, Atomic gets the final green light for connected apps.

---

## Report

Send me: the Part and step number for every Fail, the screenshot, and the bot name.
Anything that felt slow or confusing is worth noting too, even when it passed.
