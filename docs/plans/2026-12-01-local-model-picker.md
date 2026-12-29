<!-- spec-to-ship: plan -->
# Plan: a deterministic local-model picker

Requested by Erick Grau through the Local Model Picker bot (2026-12-01): the
default local model has always been the smallest one. Code first, not AI first
(docs/locks/CODE-FIRST-NOT-AI-FIRST-2026-10-07.md): the pick is a pure
function with tests, and no model is called to make it.

## Goal

Atomic picks the largest installed local model whose weights plus estimated
KV cache fit in 60% of total memory (50% on a computer that also runs other
services), steps down one model for each level of memory pressure, and never
falls back to a cloud model.

## Source spec

Erick's request relayed by Local Model Picker (id 0fc404a4-5f1d-48a2-a7b0-47dd9280d40f), and the
ownership finding below. There is no separate spec file; the rules are the
Goal above and the Tasks below.

### Ownership finding (step 1)

The installed `/Applications/Atomic.app` (0.1.218, Electron) is built from
`chibitek/atomic` (`~/repos/atomic`), not from `Atomic-Chibi`.

- `Atomic-Chibi` is a Tauri fork of Jan that runs llama.cpp and MLX models. It has no
  Ollama or LM Studio code (no `11434`, `api/tags` or `ollama` in `src-tauri/src`, `core`
  or `extensions`). The two old defaults named in the request are not read by the
  installed app: `src-tauri/src/bin/jan-cli.rs` (last commit 98a0ef9fcc, blob b2ce62ad41,
  the 4B Qwen3.5 distill, used only when that CLI finds no models) and
  `scripts/concurrent-demo/demo/client.py` (`gemma-4-E4B-it-IQ4_XS`, a demo).
- The installed app's server bundle holds the real rule. `Contents/Resources/server/server/local-models-mode.js`
  (sha256 82179316c210...) is the compiled form of `server/local-models-mode.ts` (blob d7945cc29d
  on main 237318d9a2). `chooseLocalModel` sorts by `sizeBytes` ascending ("the smallest
  suitable model", docs/chibitek/engine-tiers.md, "Local mode as built"). That is the
  bug. The tags call is `LocalModelInventory.read()` in the same file
  (`/api/tags`, `/api/ps`, `/api/show` on `127.0.0.1:11434`; LM Studio `/api/v0/models`).
- The Atomic Engine chain has a second default. `server/atomic-engine-local.ts`
  (blob 4bdde9629e) `localPicks` takes, per local host, "one it has loaded, else the first it lists".
- The installed app also holds `electron/ollama-memory.mjs` (the toggle that sets
  `OLLAMA_KV_CACHE_TYPE=q8_0` and `OLLAMA_FLASH_ATTENTION=1` through `launchctl`), which
  says Atomic does not start Ollama. `app.asar` is 2,080,620 bytes, sha256 4193bc97...;
  it was read only (extracted to /tmp, never modified).
- Context Atomic requests: Atomic Engine (Hermes) sends `num_ctx` per request, from
  the Modelfile `num_ctx`, else the model's own `context_length` from `/api/show`
  (`agent/agent_init.py` `_configure_ollama_num_ctx`, atomic-engine; `ollamaServedWindow` in
  `server/drivers/hermes-context-floor.ts`). So a model with a 262,144 window was first sized at
  262,144. Update 2026-12-01 (Erick: "cap"): `LOCAL_CONTEXT_CAP` = 131,072 tokens. The picker sizes the cache at
  the smaller of the window and the cap, and the engine's provider block in `config.yaml` gets
  `context_length: 131072`, which the engine (`hermes_cli/config_providers.py`
  `get_custom_provider_context_length`, then `_configure_ollama_num_ctx`) reads as the cap on the
  `num_ctx` it sends. It is registered at launch for every local rung of the chain, not only for a
  model a bot was pinned to.
- Nobody else is on it: no open PR in chibitek/atomic touches local model choice
  (open PRs #768, #645, #610, #471 and others were read, none edits `local-models-mode.ts`), and
  no branch has commits against it (`Dev_Erick-engine-local-chain`, `Dev_Erick-oss-local-first`,
  `Dev_Erick-model-fallback` have none ahead of main; they were merged earlier).

## Dependency graph

Task 1 (estimate and budget) before Task 2 (choice) before Task 3 (discovery) before Task 4
(Atomic Engine chain). Task 5 (the one setting) needs Task 2 and feeds Tasks 2 and 4. Task 6
(docs, PR body) last.

## Tasks

### Task 1: memory estimate, budget and OS reads

- Files: `server/local-model-memory.ts`, `server/local-model-memory.test.ts`
- Acceptance: pure functions give KV elements per token from `/api/show` `model_info`
  (per-layer or scalar `head_count_kv`, `key_length`, `value_length`), else layers times
  embedding length, else a weights-based bound; footprint is weights plus KV at the
  requested context and the server's KV cache type (f16, q8_0, q4_0); budget is 60% or 50% of
  total memory; memory pressure comes from `kern.memorystatus_vm_pressure_level` on macOS
  and free memory elsewhere; KV cache type comes from `OLLAMA_KV_CACHE_TYPE` with
  `OLLAMA_FLASH_ATTENTION`, read from the environment then `launchctl getenv`.
- Verify: `pnpm vitest run server/local-model-memory.test.ts`

### Task 2: the choice

- Files: `server/local-models-mode.ts`, `server/local-models-mode.test.ts`
- Acceptance: `chooseLocalModel` keeps the capability and tier rules, drops denylisted
  specialist models, drops models whose size is unknown or whose loaded size is under half the
  listed size, drops any model over the budget (counting models other servers hold in memory),
  then takes the largest by weights (general before coding), one step smaller per pressure level.
  Never returns a cloud model. Table-driven cases use the measured data of 2026-12-01.
- Verify: `pnpm vitest run server/local-models-mode.test.ts`

### Task 3: discovery

- Files: `server/local-models-mode.ts`
- Acceptance: Ollama rows carry the served window, KV elements per token and the loaded size from
  `/api/ps`; LM Studio is read from `/api/v1/models` (size, loaded context), falling back to `/api/v0/models`.
- Verify: `pnpm vitest run server/local-models-mode.test.ts`

### Task 4: the Atomic Engine chain

- Files: `server/atomic-engine-local.ts`, `server/atomic-engine-local.test.ts`, `server/drivers/acp/custom.ts`
- Acceptance: the chain's local rung per host is the picker's choice, not the first listed.
- Verify: `pnpm vitest run server/atomic-engine-local.test.ts server/local-models-mode.e2e.test.ts`

### Task 5: the setting "This computer also runs other services"

- Files: `server/local-model-settings.ts`, `server/routes/local-models.ts`, `server/index.ts`, `src/components/LocalModelsSettings.tsx`, `src/locales/en.json`
- Acceptance: default off (workstation); on means 50%; it is saved in `DATA_DIR/local-model-settings.json`,
  read on the Local models page and changed with `PUT /api/local-models/settings`.
- Verify: `pnpm vitest run server/routes/local-models.test.ts server/local-model-settings.test.ts`

### Task 6: docs and verification

- Files: `docs/chibitek/engine-tiers.md`
- Acceptance: the "Local mode as built" text matches the new rule; typecheck, lint, the full test
  suite and a read-only run against the real Ollama on this Mac are recorded in the PR body.
- Verify: `pnpm typecheck && pnpm lint && pnpm test`

## Checkpoints

After Task 2 (the rule is in and tested), after Task 4 (both default paths use it), and before
the PR (full local verification, since GitHub Actions is off).

## Update 2026-12-01: cap, and cloud when best

- Cap: as above. Effect on this Mac: the 18.4 GB MLX coding model fits (about 60.9 GB of 76.8 GB), so
  Engineering gets a local pick; the 52 GB MLX rows still do not.
- Cloud when best: in the Atomic Engine chain only, local is chosen when a local model fits the
  budget; otherwise no local rung is named and the chain ends at the subscriptions and the engine's
  existing pay-per-use notice. No new provider, no runtime LLM call. Local mode stays strictly local.

## Risks

- A model whose architecture details are missing (MLX rows) is sized by a bound, not exactly, so
  at the capped 131,072 window it can be excluded even when it would run. The pick is then the largest model
  Atomic can verify, which is the safe side of "never swap".
- The server's KV cache type and context are per Ollama server, and Atomic reads one environment.
  A second server on the same port with other settings (TONYAI) is not visible to Atomic.
- Memory pressure is read per placement, so a pick can change between turns and reload a model.
- LM Studio's `/api/v1/models` was checked against its documentation only; LM Studio is not installed on this Mac.
- "Busy" is read as memory pressure only. CPU load is not a swap risk and is not read.
