<!-- spec-to-ship: plan -->
# Plan: Include free models in Auto

## Goal

Add a free band to Atomic's class routing, behind an off-by-default setting, with free-provider presets and a client-data guard, as the spec describes.

## Source spec

[spec.md](spec.md)

## Dependency graph

- Task 1 (billing type and presets) comes first.
- Task 2 (model billing) needs 1.
- Task 3 (free band in resolveLadder) needs 2.
- Task 4 (failover and incidents) needs 3.
- Task 5 (setting, Settings UI and docs) needs 3.
- Task 6 (client-data guard) needs 3 and stops for Erick's answer to the open question.

## Tasks

### Task 1: free billing and presets

- Files: `shared/provider-accounts.ts`, its test
- Acceptance: `Billing` includes `"free"`; OpenRouter, Google AI Studio, Groq, Cerebras and NVIDIA presets exist with `billing: "free"`, the `openai-compat` driver and key links; Mistral has a free-plan variant.
- Verify: `pnpm vitest run shared/provider-accounts`

### Task 2: model billing returns free

- Files: `server/harness-import/engine-policy.ts`, its test
- Acceptance: free presets and `:free` OpenRouter ids report `"free"`; paid ids unchanged; `paidCandidate` false for free.
- Verify: `pnpm vitest run server/harness-import/engine-policy`

### Task 3: the free band

- Files: `server/engine-tiers.ts`, `shared/engine-tiers.ts`, `server/engine-tiers.test.ts`
- Acceptance: free engines join a third band after the key band only when `includeFree` is true; otherwise skipped with `free-off`; resting free engines skipped.
- Verify: `pnpm vitest run server/engine-tiers.test.ts`

### Task 4: failover into the free band

- Files: `server/engine-failover.ts`, `server/engine-tiers.e2e.test.ts`
- Acceptance: the "Insufficient account funds" end-to-end case finishes on the free engine with the setting on and files a Team incident; stops with the plain error when off.
- Verify: `pnpm vitest run server/engine-tiers.e2e.test.ts`

### Task 5: setting, Settings UI, docs

- Files: `server/index.ts`, `server/config.ts`, the Engines settings page, `docs/chibitek/engine-tiers.md`
- Acceptance: toggle persists to `config.engineTiers.includeFree`, default off; Free tab lists free presets; docs updated.
- Verify: `pnpm typecheck && pnpm lint && pnpm test`

### Task 6: client-data guard

- Files: `server/engine-tiers.ts`, bot settings, tests
- Acceptance: a client-data bot is skipped from the free band with `client-data`, whatever the setting.
- Verify: `pnpm vitest run server/engine-tiers.test.ts`

## Checkpoints

- After Task 3: setting off reproduces today's routing; full engine-tiers suites green.
- After Task 5: manual run with one free key and every other engine forced out of funds.

## Risks

- Free-tier limits and model lists change often; presets carry only the provider, and models come from each provider's own `/models` list at runtime.
- Free models are weaker; they are last in line by design and labeled in the chat.
