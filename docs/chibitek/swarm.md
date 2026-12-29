# Swarm and shared room plans

Adapted from milind-soni/OpenMausBot (`5932c8a940`, `e3b42c7fe2`, `675c9f1489`, `5d6ddd106b`, `2523cf6955`).

## Swarm

A person asks a bot for one big job, or types `/swarm <job>`. The bot splits it and calls its `swarm` tool. A card appears with the plan and Run, Edit and Cancel. Nothing runs until a person presses Run. Each part then runs in a thread of its own, and one turn in the chat writes one result.

| Piece | Where |
| --- | --- |
| Card data | `shared/swarm.ts` |
| Durable state (`swarms.db`) | `server/swarm/store.ts` |
| Order, limits, pause, retry, merge | `server/swarm/manager.ts`, `lane.ts`, `limits.ts` |
| Turns, threads, notifications | `server/swarm/host.ts` |
| `/swarm` and the bot's tool | `server/swarm/command.ts`, `tool.ts` |
| Reading and pressing the card | `server/routes/swarm.ts` |
| The card | `src/components/SwarmCard.tsx` |

Rules that hold:

- A part is an ordinary turn of the same bot. It gets the bot's class and failover (or the engine the person picked in that chat), the approvals, the spend limit, and the same connections, Mochii and Nexus included.
- Only a person's own request in a bot's own chat can propose a swarm. Rooms, routines and parts cannot. No tool can press Run, and pressing follows the same rule as answering any card in that chat.
- Parts have a limit of their own, up to 200 in one swarm. How many run at once is in Settings > Bots Settings > the page with Parallel threads threads, under Parallel threads. Automatic is one part for each 4 GB of memory, from 2 to 10. While memory is tight, parts run one at a time.
- Pausing the bot sends running parts back in line. They continue on Resume.
- A busy bot is tried again every three seconds. Reaching the spend limit, or three parts in a row that cannot start, stops the rest and names the reason on the card.
- After a restart, running parts go back in line. One that restarts cut off three times fails.
- Parts raise no badge, no notification and no report to Chibi. The card names what failed and offers Retry failed.
- Backups leave `swarms.db` out, so a restored copy never resumes someone's work.

## Shared room plans

Bots in a room keep a written plan together with the `room_plan` tool: a short summary and up to 24 pages. Every bot in the room starts with the summary and the list of pages. A page changed since a bot read it is not overwritten: the bot gets the newer text and merges. Pages live in `room-plans/` in the data folder and go when the room is deleted.

Not ported: upstream asks a bot for a handoff page just before it compacts a room's context. Atomic has no room compaction of that kind. A bot can still write a handoff page.

## Checking it

`vitest run server/swarm server/routes/swarm.test.ts server/room-plan server/routes/room-plan.test.ts src/components/SwarmCard.test.ts`

The end-to-end tests run a real server with a scripted engine on a throwaway data folder.
