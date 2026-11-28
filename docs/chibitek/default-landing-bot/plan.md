<!-- spec-to-ship: plan -->
# Plan: Open on the Chief of Staff

## Goal

Make every "nothing selected yet" path land on the Chief of Staff, per the spec.

## Source spec

[spec.md](spec.md)

## Dependency graph

Task 1 comes first; Tasks 2 and 3 both use it and are independent of each other.

## Tasks

### Task 1: The landing rule

- Files: `src/lib/default-bot.ts`, `src/lib/default-bot.test.ts`
- Acceptance: primary flag, then workspace chief, then configured id and name, then the first bot.
- Verify: `pnpm vitest run src/lib/default-bot.test.ts`

### Task 2: Reducer and app fallback

- Files: `src/state/store.tsx`, `src/App.tsx`, `src/state/default-landing.test.ts`
- Acceptance: hydrate with no selection, a removed room and a removed bot land on the Chief of Staff; an existing selection is kept.
- Verify: `pnpm vitest run src/state`

### Task 3: New conversation and hosted welcome

- Files: `src/components/SidebarComposeMenu.tsx`, `src/components/onboarding/WelcomeGate.tsx`
- Acceptance: the picker lists the Chief of Staff first; the hosted welcome greets with it.
- Verify: `pnpm vitest run src/lib/default-bot.test.ts src/components/onboarding`

## Checkpoints

Draft PR to `Dev_Erick`; Erick approves the merge and the 0.1.130 release.

## Risks

- A roster whose Chief of Staff is hidden: hidden bots are skipped, so it falls back to the old behavior.
- Someone used to landing on their first bot: the change only affects an empty selection, and any choice they make sticks for the session.
