<!-- spec-to-ship: spec -->
# Spec: Include free models in Auto

## Objective

Give Atomic's class routing (engine tiers, `server/engine-tiers.ts`) one more place to go when every subscription is out (revised 2026-11-15, Erick: free models now come after subscriptions and **before** pay-per-use keys; the setting is **Allow free models**, also in the model picker beside Atomic Engine (Auto)): free-plan models from providers that offer a permanent free tier (OpenRouter `:free` models, Google AI Studio, Groq, Cerebras, Mistral's free plan, NVIDIA). A new setting, **Include free models in Auto**, turns this on. It is off by default.

> Revised 2026-11-24 (Erick): the free-model **locks** are removed so free models are usable for company purposes. A free turn now keeps the same memory and context (Nexus, PAW (Personal Artificial Workflows), legacy PAW folders, About the user) and the same tools as any other turn, and a bot marked "Handles client data" can fall back to a free model like any other. Only the **warnings** stay: the red risk list and the confirm dialog on the Free models card, and the per-bot "Handles client data" marker (now informational). The `client-data` skip reason and the per-turn blocked-paths / Nexus guard were deleted. Sections below describing those locks are kept for history; the setting-off behavior and the band order are unchanged.

> Revised 2026-12-29 (Erick): the switch is one tap with one warning, no confirm dialog and no risk list. The order is subscriptions, local models, free models, pay-per-use keys. A 2026-12-22 change that took free models out of Auto whatever the switch said was a misreading and is reverted. Anything below that differs is history.

Why: Mochii Engineering's thread died on "Insufficient account funds" with nothing left to try (Mochii task 1f818a22). Erick's rule is that a model or billing error never stops the user. FreeLLMAPI (github.com/tashfeenahmed/freellmapi, MIT, about 45,800 stars) shows that stacking free tiers behind failover works in practice. Atomic borrows the idea, not the product: its README says "personal experimentation only" and its model catalog comes from a paid feed, so it is not a dependency.

Who: anyone running Atomic. Chibitek client work stays protected by the data rule under Boundaries.

## Tech stack

- TypeScript on Node inside the existing Atomic server. No new dependencies, no third-party router.
- Reused: `resolveLadder` and failover (`server/engine-tiers.ts`, `server/engine-failover.ts`), `classifyEngineFailure` (`server/engine-failure.ts`), `EngineRestStore` (`server/engine-rest.ts`), provider presets (`shared/provider-accounts.ts`), the `openai-compat` driver for every new free provider (all of them speak OpenAI Chat Completions).
- Keys stay where API keys live today: outside `config.json`, reaching only their own engine instance as an environment variable.

## Commands

- `pnpm typecheck`
- `pnpm lint`
- `pnpm test` (focused: `pnpm vitest run server/engine-tiers server/harness-import/engine-policy shared/provider-accounts`)
- `pnpm spec:check docs/specs/free-models-in-auto/spec.md` and `.../plan.md`

## Project structure

- `shared/provider-accounts.ts`: `Billing` gains `"free"`. New API-key presets with `billing: "free"`: OpenRouter (free models only), Google AI Studio, Groq, Cerebras, NVIDIA. Mistral gets a free-plan variant.
- `server/harness-import/engine-policy.ts`: `modelBilling` returns `"free"` for a free-preset engine and for an OpenRouter model id ending in `:free` on any engine. `paidCandidate` stays false for free.
- `server/engine-tiers.ts`: `resolveLadder` walks a third band, `free`, after the key band, only when `LadderContext.includeFree` is true. `LadderChoice.band` gains `"free"`. New skip reasons: `"free-off"` (setting off) and `"client-data"` (see Boundaries).
- `server/engine-failover.ts`: failover reaches the free band on the same terms as the key band.
- `server/index.ts`: reads the setting from `config.engineTiers.includeFree` and passes it into each `LadderContext`.
- Settings, Engines page: the toggle plus a "Free" tab beside Subscriptions and Pay per use, listing free providers with their sign-up and key links.
- `docs/chibitek/engine-tiers.md`: the new band and the setting.

## Code style

House style from `CONTRIBUTING.md`: plain functions, comments that say why, pure logic tested without a server. Code first, not AI first: whether a model is free, and the band order, are deterministic rules, never a model call.

## Testing strategy

- Unit, `engine-policy`: `modelBilling` is `"free"` for each free preset and for `openrouter/...:free`; a paid OpenRouter id stays `"payPerUse"`.
- Unit, `resolveLadder`: with the setting off, free engines are skipped with `free-off` and never chosen; with it on, they come after every subscription rung and before any key rung, in class order; a resting free engine is skipped; a free engine is skipped with `client-data` for a bot marked as handling client data.
- Failover end to end, reusing `engine-tiers.e2e.test.ts`: the subscription and key engines both fail with "Insufficient account funds"; with the setting on the turn finishes on the free engine and a Team incident names the fallback; with it off the turn stops with the existing plain error.
- Settings: the toggle persists to `config.engineTiers.includeFree`, defaults to off, and the Free tab lists only free presets.

## Boundaries

- **Always:** off by default; free models are their own band, after subscriptions and before pay-per-use keys (2026-11-15); the chat shows that a turn ran on a free model (the existing engine label plus "free"); a Team incident is filed whenever a turn falls back into the free band; run typecheck, lint and the full suite before each commit.
- **Ask first:** putting the free band before the key band (cheaper, but weaker models and looser data terms); adding any provider not listed here; any change to how API keys are stored.
- **Never:** route through FreeLLMAPI or any other third-party aggregator; use more than one account per free provider to stretch its limits (against those providers' terms); send a turn from a bot marked as handling client data, PHI, Captures or SIEM content to a free model, because free plans may train on prompts; fetch a model catalog from an outside feed.

## Success criteria

- With the setting off, routing is exactly what it is today (existing engine-tiers suites pass unchanged).
- With the setting on and one free key added, a turn whose subscription and key engines are all out of funds finishes on the free model, with no error shown, and a Team incident records the fallback.
- A client-data bot never lands on a free model, with the setting on or off.
- Settings shows the toggle and the Free tab, and the docs describe both.

## Open questions

- Which bots count as handling client data. Proposal: reuse the existing personal/company line plus a per-bot "Client data" switch, default on for bots in client-facing teams.
