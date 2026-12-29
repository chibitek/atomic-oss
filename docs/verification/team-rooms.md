# Team Rooms

Team Rooms (docs/chibitek/team-room-plan.md) need a Chibitek (Stiki) sign-in
and the `atomic-rooms` backend, so the shared control surface proves only the
local half. The rest is covered by tests that never touch the user's app or
live rooms.

## The local half, through control-omb

```sh
node --experimental-strip-types scripts/control-omb.ts ui launch
H=/tmp/openmausbot-verify-data-XXXXXX/ui.json
curl -s http://127.0.0.1:PORT/api/team-rooms            # {"enabled":false}
pnpm control:omb ui flag --ui $H --set features.teamRooms=true
pnpm control:omb ui eval --ui $H --js "location.reload(); 'ok'"
pnpm control:omb ui snapshot --ui $H --interactive       # button "Share to a Team Room"
pnpm control:omb ui click --ui $H --name "Tools"
pnpm control:omb ui click --ui $H --name "Team Rooms"
pnpm control:omb ui snapshot --ui $H                      # "Sign in to Chibitek to use Team Rooms"
```

Expected: with the flag off there is no Team Rooms control anywhere and the
API answers `{"enabled":false}`. With it on and nobody signed in to Chibitek,
the page asks for the sign-in and the Share dialog opens but cannot create a
room.

## The room turn, through the real server

`server/team-rooms.e2e.test.ts` starts the real server with the fake Claude
CLI, a fake rooms backend on a loopback port and the loopback-only test
sign-in (`OMB_TEST_STIKI_SESSION`, honoured only when `ATOMIC_ROOMS_URL` is a
loopback URL). It proves, on the engine's real argv, system prompt and MCP
config, that a cross-company room turn runs with no built-in tools
(`--tools ""`), no Nexus or Mochii server, no profile, memory or recent work,
in an empty folder; that the owner's card opens for someone else's request and
the room sees "Waiting for Kevin to approve" and the decision; that the usage
row carries the room and who asked; and that the Private Bot cannot be added
or shared.

The fixture pins the bot to Codex, whose file tools cannot be disabled by
Atomic, and verifies that the normal engine selection uses Claude for this
room reply without changing the bot's saved selection. With Claude resting,
the room request fails instead of dispatching to the incompatible engine.
`server/team-rooms/team-rooms.test.ts` also checks Atomic Engine eligibility,
explicit file sharing, ordinary chats, and refreshed engine capabilities.

## The backend, against the real project

```sh
# RLS and triggers: one transaction, always rolled back.
psql "$ATOMIC_ROOMS_DB" -v ON_ERROR_STOP=1 -f supabase/atomic-rooms/tests/rls.sql   # "rls: all passed"
# Every rooms-api route with four test people in four test realms; removes
# everything it creates.
ROOMS_SERVICE_KEY=... node supabase/atomic-rooms/tests/e2e.mjs                       # "e2e: all passed"
```

The Stiki token check in `/session` is the one part neither can run without
Stiki's signing key; it is exercised once Atomic's Chibitek sign-in ships.
