<!-- spec-to-ship: spec -->
# Spec: Atomic Live, drive This computer live

## Objective

Erick asked on 2026-12-16 to bring the live computer-driving experience shown
by two open-source projects, Opensky and Freefall (both MIT, both audited and
forked to chibitek/opensky and chibitek/freefall), into Atomic as Atomic's own
feature. A person turns Atomic Live on for a bot, says or types what to do, and
watches it happen on This computer, with an instant answer for common
commands, the bot planning anything bigger, and an immediate way to take over.

## Non-goals (hard limits)

- No code, prompts or assets copied from Opensky, Freefall or any other
  product. Ideas only, credited in NOTICE.
- No second model or new provider path. The fast decider is code; planning
  is an ordinary bot message so classes and the quota fallback apply.
- No screen recording or frame upload. The change gate keeps only a coarse
  brightness grid in memory.
- No new way for a bot to start or steer a session.

## Tech stack

TypeScript server modules (server/atomic-live, server/routes/atomic-live.ts), Electron
main-process ES modules for the HUD, overlay, Esc and sampler, React for the
toggle. Cua Driver through the existing hostCuaCall and remoteInput. No new
dependencies.

## Commands

- pnpm typecheck
- pnpm lint
- pnpm vitest run server/atomic-live server/routes/atomic-live.test.ts electron/atomic-live- src/lib/atomic-live.test.ts

## Project structure

See docs/atomic-live.md, section Files.

## Code style

Plain, typed, rule lists over models (repo lock 2026-10-07). No em dashes in
copy. Privacy comments where text could leak.

## Testing strategy

Unit tests for every pure part (deny rules with deny.rs-style cases, tool
policy and the bridge gate, instant grammar, decider, executor, session
lifecycle, credential-free env, input guard, double Esc, frame diffing), an
HTTP route test over a real server, a controller test with Electron faked
(IPC registration, origin checks, windows, Esc, guard, sampler), and a
renderer driver test.

## Boundaries

- Always: the safety rules run on the person's words and on every computer
  tool call on This computer; pause holds the bot's hands; Esc twice stops.
- Ask first: anything a confirm rule names goes back to the person in chat.
- Never: log or store typed text, send frames anywhere, pass keys or tokens
  to Cua Driver, let a bot token use /api/atomic-live.

## Success criteria

- "scroll down", "new tab", "type hello" act in well under a second with no
  model call.
- An open-ended request reaches the bot as a normal message on its class.
- Moving the mouse while Atomic Live waits pauses it; Esc pauses; Esc twice stops
  and ends the bot's turn.
- "type rm -rf /" and a bot's type_text of a pipe-to-shell are refused.
- typecheck, lint and every Atomic Live test green.

## Open questions

- Voice in the HUD uses Atomic Dictation typing into the HUD field. A
  dedicated push-to-talk inside the HUD can follow if Erick wants it.
- During the bot's planned turn the input guard stands down (the bot moves
  the cursor itself); a per-call bot-input signal from the bridge would let
  it stay on. Deferred.
