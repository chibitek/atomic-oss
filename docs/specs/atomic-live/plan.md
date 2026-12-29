<!-- spec-to-ship: plan -->
# Plan: Atomic Live

## Goal

Ship Atomic Live per docs/specs/atomic-live/spec.md on Dev_Erick-atomic-live, ready for
Erick's push approval.

## Source spec

docs/specs/atomic-live/spec.md

## Dependency graph

Task 1 (server core) -> Task 2 (route and bridge policy) -> Task 3 (Electron
HUD, overlay, guard, sampler) -> Task 4 (renderer toggle and driver) ->
Task 5 (docs and release notes). Tests land with each task.

## Tasks

### Task 1: Server core

deny-rules, tool-policy, instant-commands, decider, executor, session.

Acceptance criteria: deny.rs-style cases, grammar, decider, executor and
session lifecycle tests green.

Verify: pnpm vitest run server/atomic-live

### Task 2: Route, bridge policy, credential-free driver env

server/routes/atomic-live.ts wired in server/index.ts; policy hook in
server/mcp-bridge.ts used by server/local-computer-proxy.ts;
credentialFreeEnv for every Cua Driver child.

Acceptance criteria: route test over real HTTP green; bridge refuses a
destructive call even with no hold.

Verify: pnpm vitest run server/routes/atomic-live.test.ts server/atomic-live/tool-policy.test.ts

### Task 3: Electron

Controller, guard, frames, preload, HUD and overlay pages, registered from
registerCuaIpc.

Acceptance criteria: guard, double Esc, frame diff and controller IPC tests
green.

Verify: pnpm vitest run electron/atomic-live-

### Task 4: Renderer

src/lib/atomic-live.ts, AtomicLiveButton in the chat header, ogb types, strings.

Acceptance criteria: driver test green; typecheck clean.

Verify: pnpm vitest run src/lib/atomic-live.test.ts and pnpm typecheck

### Task 5: Docs

docs/atomic-live.md, handbook section 8, docs site page, release notes, NOTICE.

Acceptance criteria: pnpm lint green (copy, spec and ratchet checks).

Verify: pnpm lint

## Checkpoints

- After Task 2: server tests and server typecheck green.
- After Task 5: full typecheck, lint and all Atomic Live tests green; commit on
  Dev_Erick-atomic-live; wait for Erick before push.

## Risks

- Global Esc could swallow Esc in other apps: held only while the bot may
  act, released after a pause.
- The bot's own cursor moves during a planned turn could read as the person:
  the guard stands down in that state; Esc and Pause remain.
- Linux host control is off (issue #345): Atomic Live reports Computer use is not
  ready there.
