<!-- spec-to-ship: spec -->
# Spec: Open on the Chief of Staff

## Objective

When Atomic opens for the first time, opens a new window, or loses the open
bot or room, it lands on the Chief of Staff instead of whichever bot happens to
be first in `bots.json`. Erick asked for this on Oct 8, 2026: his install opened
on "Claude (Personal)", the oldest record in his roster, while Chibi (his Chief
of Staff, which his Grok Bot Chief of Staff was merged into) sat at index 36.

Before this change the reducer's `hydrate` case picked `action.bots[0]` when
nothing was selected (`src/state/store.tsx`), and `App.tsx` fell back to
`state.bots[0]`. The server sends bots in stored order (`GET /api/bots` in
`server/index.ts`), which is creation order, not the sidebar order that pins
Chibi first.

## Tech stack

TypeScript, React 19 and the existing reducer in `src/state/store.tsx`;
Vitest for tests. No new dependency, no server or schema change.

## Commands

- `pnpm vitest run src/lib/default-bot.test.ts src/state/default-landing.test.ts`
- `pnpm typecheck`
- `pnpm lint`

## Project structure

- `src/lib/default-bot.ts`: the landing rule (new).
- `src/state/store.tsx`: `hydrate`, `groupDeleted` and `deleteBot` use it.
- `src/App.tsx`: the no-selection fallback uses it.
- `src/components/SidebarComposeMenu.tsx`: New conversation lists the Chief of Staff first.
- `src/components/onboarding/WelcomeGate.tsx`: the hosted welcome greets with the Chief of Staff.

## Code style

Deterministic code only (LOCK 2026-10-07, code first). The rule, in order:

1. The Primary Bot flag the server already sends (`builtin: "chibi"`, see `shared/primary-bot.ts`).
2. The workspace Chief of Staff flag (`chiefOfStaff` with no section).
3. `DEFAULT_LANDING_BOT`: a configured id, then an exact name ("Chief of Staff").
4. The old behavior: the first bot the server sent.

Hidden bots never match steps 1 to 3.

## Testing strategy

Unit tests in `src/lib/default-bot.test.ts` cover the rule order, hidden bots,
config overrides, the fallback and the New conversation order. Reducer tests in
`src/state/default-landing.test.ts` cover first run, a name match, the fallback
with no Chief of Staff, an explicit choice kept across a re-hydrate, a new
window landing on the primary, and a removed selection.

## Boundaries

- **Always:** keep a selection the person made while it still exists; run typecheck, lint and the tests.
- **Ask first:** persisting the last-used bot across launches, which would change first-open behavior again.
- **Never:** call a model to choose the bot, or add a setting that makes another bot the Primary Bot.

## Success criteria

- A fresh window on a roster where Chibi is last opens Chibi.
- A roster with no Chief of Staff opens the first bot, as before.
- Picking another bot, then reconnecting, keeps that bot.
- New conversation with an empty search and Enter opens the Chief of Staff.

## Open questions

None. Last-used persistence across launches stays out of scope unless Erick asks.
