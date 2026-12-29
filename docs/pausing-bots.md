# Pausing a bot or a team

**Pause bot** (right-click a bot in the sidebar) and **Pause team** (right-click a team) stop everything that bot or
team is doing and keep it from starting anything new until you choose **Resume**. Only the owner or an Administrator
can pause. Chibi and the Private Bot can be paused too.

What happens right away, for every bot it pauses:

- every conversation that is working stops, as Stop does, including the work it handed to other bots;
- a routine run or a room turn in progress is stopped.

Until it is resumed:

- a message to it is refused with a line saying it is paused and how to resume it;
- its recurring routines skip their runs, with no failure alert;
- one-time, manual and webhook runs, and messages already in its queue, wait and start when it is resumed;
- a bot that tries to hand it work is told it is paused, and not to route around it;
- in a room it is skipped, and the room goes on with its other members.

Its conversations, memory, settings and routines are all kept. A team keeps its pause when it is renamed, and a bot
moved into a paused team is paused with it. Each pause and resume is recorded in the activity log.

`GET /api/paused` answers `{ bots, teams, heldBots }`. `POST /api/paused` takes
`{ "kind": "bot" | "team", "id": "<bot id or team name>", "paused": true | false }`. A bot cannot call it. A refused
message answers `409` with the code `bot_held`.
