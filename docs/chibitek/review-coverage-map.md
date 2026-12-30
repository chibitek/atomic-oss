# Atomic review coverage map

Status: draft for Erick Grau's review. Machine-readable twin: [review-coverage-map.json](review-coverage-map.json).

Built from chibitek/atomic at Dev_Erick ad263fd5 on 2026-12-14. Every tracked file (5720) is assigned to exactly one domain (0 unassigned). This map is the checklist for the daily Atomic review and test loop: what exists, where it lives, what already tests it, how to test it, and which weekday it is reviewed.

## What this map covers

| Count | What |
| --- | --- |
| 44 | review domains (features, routines, loops, engines, connectors, clients, tooling) |
| 3 | domains with category client |
| 6 | domains with category connector |
| 6 | domains with category engine |
| 20 | domains with category feature |
| 1 | domains with category loop |
| 3 | domains with category routine |
| 5 | domains with category tooling |
| 35 | background loops, timers and retry loops, each with source files and existing tests |
| 16 | HTTP, IPC and MCP route groups |
| 4116 | tracked non-test files |
| 1604 | tracked test, fixture and smoke files |

## Weekly rotation

Each domain has one weekday. A daily run takes today's row; a full week covers everything. Sunday is the heaviest by raw file count only because it holds mobile apps, docs and third-party assets, which are reviewed by reading and build checks, not run.

| Day | Theme | Domains | Source files | Test files |
| --- | --- | --- | --- | --- |
| Monday | Chat core: server entry, turn pipeline, threads, bots, approvals | http-server-core, turn-pipeline, threads-messages, bots-profiles, approvals-governance | 164 | 226 |
| Tuesday | Engines and accounts: Claude, Codex, ACP family, OpenAI-compatible, Atomic Engine, local models, billing | engine-claude, engine-codex, engine-acp, engine-openai-compat, engine-atomic, engine-local-models, provider-accounts-billing | 175 | 173 |
| Wednesday | Connectors and memory: MCP, Nexus and PAW (Personal Artificial Workflows), vault, skills and add-ons, webhooks, MCP server, Cloudflare and Supabase | connectors-mcp, memory-nexus-paw, vault-secrets, skills-addons-hooks, webhooks-slack, cloudflare-control-plane, mcp-server-and-control | 277 | 134 |
| Thursday | Routines, teams, computers: routines, team rooms, computer use, watch-along, backups, CLI, fakes | routines, teams-rooms-fleet, computer-use, watch-along-voice, workspace-backup, cli-and-service, server-testing-fakes | 133 | 199 |
| Friday | Front end: chat UI, sidebar and onboarding, settings, routines and teams UI, shared types and locales | ui-chat, ui-sidebar-navigation, ui-settings-engines-accounts, ui-routines-teams-watch, ui-shared-and-i18n | 643 | 371 |
| Saturday | Desktop shell: Electron main, updater, native input, CUA, companion | electron-shell, electron-updater, electron-native-input, electron-computer-use, electron-companion-secrets, companion-service | 191 | 126 |
| Sunday | Mobile, IDE, release and tooling: iOS, Android, VS Code, packaging, real-app scripts, ratchets, docs | ios-app, android-app, vscode-extension, release-packaging, real-app-verify-and-smoke, quality-ratchets-evals, assets-and-docs | 2533 | 375 |

## How a daily run uses this map

1. Find today's slice (weekday row above, or the weekly field in the JSON). Recompute assignments with git ls-files and the patterns in the JSON. Any file that matches no domain is itself a finding: add it to a domain in the same pull request as the review.
2. Run the baseline once per run: pnpm typecheck, pnpm lint (this includes the ratchets), then for each domain in the slice the unit and integration commands below.
3. Review the slice's source files for bugs: logic errors, unbounded retry or loops, missing cleanup of timers, race conditions between the loops listed below, auth and tenant scope on routes, secret handling. Prefer a failing test or a reproduced fixture run over opinion.
4. Real-app checks: use the recipes named per domain. They drive an isolated fixture (control-omb launch and control-omb ui), never the user's live app or data. See the real-app section at the end.
5. File every confirmed bug in the Mochii Feedback project (project id 8d795c76-974c-4422-9fb6-8d6ddac1f474), which is where the in-product Feedback button already saves for every Chibitek platform. Atomic bugs use the title prefix Atomic:, the Bug section (66ceacdb-a7f8-4dca-8520-2b0ccddf748f) and the Platforms custom field value atomic. Never ask where bugs go. Dedupe with a fingerprint: put the token [AR-<first 8 hex of sha1(domain-id | primary file | symbol or failing test | one-line failure signature)>] at the end of the title and as the first line of the description, and scan existing open Feedback tasks for that token before creating one.
6. For each confirmed bug open a draft pull request into Dev_Erick with the fix and a regression test that fails without it. Erick merges on a card. Never merge, never change .github/workflows, never edit a ratchet baseline to get green.
7. After each Atomic release, re-run the regression tests added for open bugs against the release commit. A pass closes the Mochii task, a fail reopens it, and one short summary goes to Erick.

## Domains by weekday

### Monday

#### http-server-core: HTTP server entry, request dispatch and config

Category: feature. server/index.ts (the ~25k line monolith: request handler, /api route blocks, boot wiring, timers), the route table in server/routes, auth gate, config, contracts, schema, ports, CLI entry.

- Files: 32 source, 29 tests. Main locations: server/routes (3), server/capped-body.ts (1), server/child-env.ts (1), server/config.ts (1), server/contracts.ts (1), server/control-client.ts (1), server/data-dir-lease.ts (1), server/desktop-loopback-gate.ts (1).
- Key files: server/capped-body.ts, server/child-env.ts, server/config.ts, server/contracts.ts, server/control-client.ts, server/data-dir-lease.ts, server/desktop-loopback-gate.ts, server/env-path.ts, server/environment.ts, server/exit.ts, server/graceful-shutdown.ts, server/hosted-contract.ts, server/index.ts, server/instance-keys.ts and 18 more in the JSON.
- Existing tests: 29 files (27 vitest unit and integration, 2 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/server-settings.md, docs/verification/desktop-server-connection.md, docs/verification/desktop-server-recovery.md.

#### turn-pipeline: Chat turn pipeline (dispatch, context, streaming, steering, watchdog)

Category: feature. One chat turn end to end: dispatch guard, context assembly and budget, delta context, compaction, streaming and SSE fanout, steer queue, queued follow-ups, tool results, turn watchdog, resume and checkpoint recovery.

- Files: 41 source, 52 tests. Main locations: server/harness (3), server/hooks (2), server/channel-queue.ts (1), server/checkpoint-recovery.ts (1), server/checkpoints.ts (1), server/commands.ts (1), server/compaction-summary.ts (1), server/context-budget.ts (1).
- Key files: server/channel-queue.ts, server/checkpoint-recovery.ts, server/checkpoints.ts, server/commands.ts, server/compaction-summary.ts, server/context-budget.ts, server/context-rebuild.ts, server/delta-context.ts, server/guarded-requests.ts, server/harness/bus.ts, server/harness/http.ts, server/harness/registry.ts, server/hidden-ai-text.ts, server/hooks/omb-hook.ts and 27 more in the JSON.
- Existing tests: 52 files (42 vitest unit and integration, 10 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/chat-turns.md, docs/verification/context-compaction.md, docs/verification/model-evidence.md, docs/verification/tool-results.md, docs/verification/digests.md, docs/verification/chat-polish.md, scripts/verify-chat-polish.ts.

#### threads-messages: Threads, messages, attachments, search and history

Category: feature. Thread events log and retention sweep, titles, starters, message DB, reactions, files, attachments, generated images, recall/search, recent work, text actions, Office/zip text extraction, activity digest.

- Files: 27 source, 47 tests. Main locations: server/routes (3), server/attachment-mimes.ts (1), server/attachments.ts (1), server/comms-visibility.ts (1), server/decision-log.ts (1), server/digest.ts (1), server/generated-image.ts (1), server/group-thread-usage.ts (1).
- Key files: server/attachment-mimes.ts, server/attachments.ts, server/comms-visibility.ts, server/decision-log.ts, server/digest.ts, server/generated-image.ts, server/group-thread-usage.ts, server/message-db.ts, server/message-file.ts, server/message-reactions.ts, server/notify.ts, server/office-text.ts, server/recall-disclosure.ts, server/recall-query.ts and 13 more in the JSON.
- Existing tests: 47 files (39 vitest unit and integration, 8 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/threads.md, scripts/verify-threads.ts, docs/verification/mentions.md, scripts/verify-mentions.ts, docs/verification/shared-deliverables.md, docs/verification/ios-threads.md, docs/verification/android-threads.md, docs/verification/guarded-messages.md, docs/verification/mobile-generated-images.md.

#### bots-profiles: Bots, profiles, Chibi and Primary Bot setup

Category: feature. Bot directory, profiles and revisions, work modes, visibility, folders and cwd, packages and export, builtin Chibi, new-bot defaults, Chief of Staff, personal bot and goals, primary bot, pin order, avatars, brand.

- Files: 37 source, 61 tests. Main locations: server/routes (3), server/avatar-image.ts (1), server/avatar-subscription.ts (1), server/bot-cwd.ts (1), server/bot-directory.ts (1), server/bot-folder.ts (1), server/bot-overview.ts (1), server/bot-package.ts (1).
- Key files: server/avatar-image.ts, server/avatar-subscription.ts, server/bot-cwd.ts, server/bot-directory.ts, server/bot-folder.ts, server/bot-overview.ts, server/bot-package.ts, server/bot-profile.ts, server/bot-summary.ts, server/bot-visibility.ts, server/bot-work-modes.ts, server/brand.ts, server/builtin-chibi.ts, server/chibi-defaults.ts and 23 more in the JSON.
- Existing tests: 61 files (42 vitest unit and integration, 19 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/bot-settings.md, scripts/verify-bot-settings.ts, docs/verification/bot-continuity.md, docs/verification/check-in-cards.md, docs/verification/ready-queue.md, docs/verification/onboarding.md, scripts/verify-onboarding-ui.ts, docs/verification/avatar-providers.md, scripts/verify-avatar-providers.ts.

#### approvals-governance: Approvals, permissions, delegation, God mode and managed policy

Category: feature. Approval grants and auto-approve, Full Access, peer approvals and provenance, delegations and sweeps, task authorizations, God mode goals and run host, tool policy, credential cards, HIPAA, managed policy, plans, admin activity, incidents.

- Files: 27 source, 37 tests. Main locations: server/admin-activity.ts (1), server/agent-tool-policy.ts (1), server/approval-grants.ts (1), server/auto-approve.ts (1), server/company-document-check.ts (1), server/credential-card-request.ts (1), server/delegated-full-access.ts (1), server/delegations.ts (1).
- Key files: server/admin-activity.ts, server/agent-tool-policy.ts, server/approval-grants.ts, server/auto-approve.ts, server/company-document-check.ts, server/credential-card-request.ts, server/delegated-full-access.ts, server/delegations.ts, server/engine-platform-fleet.ts, server/enterprise.ts, server/god-mode-goal.ts, server/god-mode-run-host.ts, server/god-mode.ts, server/group-goal-run.ts and 13 more in the JSON.
- Existing tests: 37 files (25 vitest unit and integration, 12 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/full-access.md, docs/verification/peer-approvals.md, docs/verification/goal-approval-continuity.md, docs/verification/skill-approval-lifecycle.md, docs/verification/enterprise-license.md, docs/verification/interval-restrictions.md, scripts/testing/approval-ui-smoke.cjs, scripts/smoke-approval-modes.cjs, scripts/testing/skill-approval-ui-smoke.cjs.

### Tuesday

#### engine-claude: Engine: Claude (CLI driver, accounts, elicitation, MCP recovery)

Category: engine. Claude Code CLI driver, login/auth status, plan mode, elicitation, MCP recovery, Claude accounts and update, Connected via Claude.

- Files: 17 source, 20 tests. Main locations: server/drivers (8), server/claude-account-connectors.ts (1), server/claude-accounts.ts (1), server/claude-code-connect.ts (1), server/claude-update.ts (1), server/oauth-account-core.ts (1), server/oauth-account-internal.ts (1), server/oauth-account-tools.ts (1).
- Key files: server/claude-account-connectors.ts, server/claude-accounts.ts, server/claude-code-connect.ts, server/claude-update.ts, server/drivers/claude-auth-status.ts, server/drivers/claude-elicitation.ts, server/drivers/claude-login-auth.ts, server/drivers/claude-mcp-recovery.ts, server/drivers/claude-message.ts, server/drivers/claude-stdin.ts, server/drivers/claude.ts, server/drivers/session-allow-key.ts, server/oauth-account-core.ts, server/oauth-account-internal.ts and 3 more in the JSON.
- Existing tests: 20 files (18 vitest unit and integration, 2 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/claude-account.md, scripts/verify-claude-account.ts, scripts/verify-claude-auth-settings.ts, docs/verification/claude-tool-lifecycle.md, docs/verification/subscription-bots.md.

#### engine-codex: Engine: Codex (app-server driver, device auth, instructions, browser routing)

Category: engine. Codex app-server driver, device sign-in, personal accounts, approval presets, MCP name mapping and recovery, image generation, instructions, tool surface.

- Files: 12 source, 11 tests. Main locations: server/drivers (12).
- Key files: server/drivers/codex-approval-presets.ts, server/drivers/codex-catalog.ts, server/drivers/codex-device-auth.ts, server/drivers/codex-elicitation.ts, server/drivers/codex-identity.ts, server/drivers/codex-image.ts, server/drivers/codex-instructions.ts, server/drivers/codex-mcp-names.ts, server/drivers/codex-mcp-recovery.ts, server/drivers/codex-personal.ts, server/drivers/codex-tool-surface.ts, server/drivers/codex.ts.
- Existing tests: 11 files (11 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/codex-account.md, scripts/verify-codex-account.ts, docs/verification/codex-browser-routing.md, scripts/verify-codex-browser-acceptance.ts, docs/verification/codex-helpers.md, scripts/verify-codex-helpers.ts, docs/verification/codex-instructions.md, scripts/verify-codex-instructions.mjs, scripts/verify-codex-sandbox.mjs, scripts/verify-codex-search-acceptance.ts, scripts/verify-codex-surface-live.ts.

#### engine-acp: Engines: ACP family (Gemini, Cursor, Kimi, Qwen, OpenCode, Hermes, Vibe, Droid, Grok, custom)

Category: engine. Shared ACP core (sessions, set_config_option, model pin fallback, mode read-back, MCP limit, setup failure, tool log) plus the per-agent adapters.

- Files: 28 source, 28 tests. Main locations: server/drivers (25), server/engine-failure.ts (1), server/hermes-reply-failure.ts (1), server/model-fallback-repair.ts (1).
- Key files: server/drivers/acp/core.ts, server/drivers/acp/cursor.ts, server/drivers/acp/custom.ts, server/drivers/acp/droid.ts, server/drivers/acp/gemini.ts, server/drivers/acp/grok.ts, server/drivers/acp/hermes-hosts.ts, server/drivers/acp/hermes-memory-lock.ts, server/drivers/acp/hermes.ts, server/drivers/acp/kimi-turn-failure.ts, server/drivers/acp/kimi.ts, server/drivers/acp/mcp-limit.ts, server/drivers/acp/mode-readback.ts, server/drivers/acp/model-fallback.ts and 14 more in the JSON.
- Existing tests: 28 files (26 vitest unit and integration, 2 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/opencode-variants.md, scripts/verify-opencode-permissions.ts, docs/verification/qwen-models.md, scripts/verify-qwen-models.ts, docs/verification/provider-recovery.md, docs/verification/engines.md.

#### engine-openai-compat: Engines: OpenAI-compatible and hosted chat drivers

Category: engine. OpenAI chat protocol and tools, openai-compat idle handling, Mistral, MiniMax, Ollama Cloud, GitHub Copilot, Grok, Pi, Antigravity, Apple Intelligence, built-in and box agents, agents catalog and proxy, chat tool approval and images.

- Files: 52 source, 45 tests. Main locations: server/drivers (44), server/apple-account-tools.ts (1), server/apple-data.ts (1), server/apple-intelligence.ts (1), server/hosted-models.ts (1), server/injected-model-rest.ts (1), server/model-access-recovery.ts (1), server/model-access-refusal.ts (1).
- Key files: server/apple-account-tools.ts, server/apple-data.ts, server/apple-intelligence.ts, server/drivers/agents-call.ts, server/drivers/agents-catalog.ts, server/drivers/agents-client.ts, server/drivers/agents-credential.ts, server/drivers/agents-proxy.ts, server/drivers/agents-result.ts, server/drivers/agents-vault.ts, server/drivers/antigravity-acp.ts, server/drivers/antigravity-release.ts, server/drivers/antigravity-runtime.ts, server/drivers/antigravity.ts and 38 more in the JSON.
- Existing tests: 45 files (42 vitest unit and integration, 3 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/openai-tools.md, docs/verification/engines-ui.md, scripts/verify-engines-ui.ts, scripts/verify-grok-images.ts, docs/verification/local-models.md.

#### engine-atomic: Engine: Atomic Engine, tiers, failover, model levels and gateway

Category: engine. Atomic Engine (auto), classes, accounts, runtime, release, tiers view, engine failover and probes, model gateway ladder/route/usage, model levels (rankings, baselines, weekly refresh), engine rests and install.

- Files: 42 source, 39 tests. Main locations: server/model-levels (20), server/model-gateway (4), server/routes (2), server/atomic-engine-accounts.ts (1), server/atomic-engine-classes.ts (1), server/atomic-engine-local.ts (1), server/atomic-engine-release.ts (1), server/atomic-engine-runtime.ts (1).
- Key files: server/atomic-engine-accounts.ts, server/atomic-engine-classes.ts, server/atomic-engine-local.ts, server/atomic-engine-release.ts, server/atomic-engine-runtime.ts, server/atomic.ts, server/connection-cap-failover.ts, server/engine-failover.ts, server/engine-install.ts, server/engine-probe.ts, server/engine-rest.ts, server/engine-tiers-view.ts, server/engine-tiers.ts, server/model-gateway/failover.ts and 28 more in the JSON.
- Existing tests: 39 files (30 vitest unit and integration, 9 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/engines.md, docs/verification/engines-ui.md, docs/verification/provider-recovery.md, scripts/smoke-atomic-engine.mjs, scripts/e2e-atomic-engine-failover.mjs, scripts/e2e-atomic-engine-failed-turn.mjs, scripts/verify-engines-ui.ts.

#### engine-local-models: Engine: local models (Ollama, local inject, memory, routing)

Category: engine. Local model settings, memory budget, mode and routing, local inject driver, routes, Ollama setup, on-device Apple intelligence.

- Files: 5 source, 6 tests. Main locations: server/local-model-memory.ts (1), server/local-model-settings.ts (1), server/local-models-mode.ts (1), server/local-routing.ts (1), server/routes (1).
- Key files: server/local-model-memory.ts, server/local-model-settings.ts, server/local-models-mode.ts, server/local-routing.ts, server/routes/local-models.ts.
- Existing tests: 6 files (5 vitest unit and integration, 1 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/local-models.md, docs/verification/qwen-models.md.

#### provider-accounts-billing: Provider accounts, sign-in, usage, spend and billing

Category: feature. Provider accounts and key checks, auth sessions, account sign-in, Stiki sessions, usage ledger, spend cap, pay-per-use, plan credit, subscription bots, avatar subscription.

- Files: 19 source, 24 tests. Main locations: server/routes (3), server/account-signin.ts (1), server/accounts-proxy.ts (1), server/chibitek-mcp-signin.ts (1), server/cli-api-setup.ts (1), server/cli-login.ts (1), server/pay-per-use.ts (1), server/plan-credit.ts (1).
- Key files: server/account-signin.ts, server/accounts-proxy.ts, server/chibitek-mcp-signin.ts, server/cli-api-setup.ts, server/cli-login.ts, server/pay-per-use.ts, server/plan-credit.ts, server/provider-accounts.ts, server/provider-auth-sessions.ts, server/provider-icon.ts, server/provider-key-check.ts, server/routes/accounts.ts, server/routes/provider-accounts.ts, server/routes/subscription-bots.ts and 5 more in the JSON.
- Existing tests: 24 files (21 vitest unit and integration, 3 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/spend-cap.md, docs/verification/usage-ledger.md, docs/verification/subscription-bots.md, scripts/verify-subscription-avatar.mjs, docs/verification/provider-recovery.md.

### Wednesday

#### connectors-mcp: Connectors: MCP gate, marketplace, discovery, bridge, health and recovery

Category: connector. MCP registry, gate and fallback, auth state and signals, health probes, discovery/recovery retry, remote bridge, elicitation, secrets, tool schema/images/hints/trim, marketplace search and featured add, container and VPS MCP, company MCP tenancy, Chibitek MCP credentials.

- Files: 38 source, 37 tests. Main locations: server/threat-scan (8), server/chibitek-mcp-credentials.ts (1), server/company-mcp-tenancy.ts (1), server/connection-credential.ts (1), server/container-mcp.ts (1), server/editor-connect.ts (1), server/marketplace-search.ts (1), server/mcp-auth-signal.ts (1).
- Key files: server/chibitek-mcp-credentials.ts, server/company-mcp-tenancy.ts, server/connection-credential.ts, server/container-mcp.ts, server/editor-connect.ts, server/marketplace-search.ts, server/mcp-auth-signal.ts, server/mcp-auth-state.ts, server/mcp-bridge.ts, server/mcp-elicitation.ts, server/mcp-featured-add.ts, server/mcp-gate-config.ts, server/mcp-gate-fallback.ts, server/mcp-gate.ts and 24 more in the JSON.
- Existing tests: 37 files (31 vitest unit and integration, 6 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/connect-policy.md, docs/verification/mcp-catalog-recovery.md, docs/verification/mcp-discovery-recovery.md, docs/verification/connection-credentials.md, scripts/testing/control-omb-ui.e2e.test.ts.

#### memory-nexus-paw: Memory: Nexus write-back and read-back, PAW workspace sync, About me

Category: connector. Nexus memory client, outbox, backoff, read-back, import offer and policy; PAW loader, workspace, sync and change rounds, templates and change requests; memory policy and store; About me sync; memory journal.

- Files: 30 source, 21 tests. Main locations: server/nexus-memory (13), server/paw (11), server/about-me-sync.ts (1), server/board (1), server/memory-journal.ts (1), server/memory-policy.ts (1), server/memory-store.ts (1), server/routes (1).
- Key files: server/about-me-sync.ts, server/board/nexus-board.ts, server/memory-journal.ts, server/memory-policy.ts, server/memory-store.ts, server/nexus-memory/backoff.ts, server/nexus-memory/client-link.ts, server/nexus-memory/client.ts, server/nexus-memory/import-offer-copy.ts, server/nexus-memory/import-offer.ts, server/nexus-memory/index.ts, server/nexus-memory/outbox.ts, server/nexus-memory/outcome.ts, server/nexus-memory/policy.ts and 16 more in the JSON.
- Existing tests: 21 files (18 vitest unit and integration, 3 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/nexus-memory.md, scripts/paw-history.mjs, scripts/verify-company-backups.mjs.

#### vault-secrets: Vault, secrets and credentials

Category: feature. Vault store, request and fill, runtime, routes; phone secret identity; private scope and share; redaction.

- Files: 10 source, 15 tests. Main locations: server/vault (5), server/phone-secret.ts (1), server/private-scope-key.ts (1), server/private-screen-capture.ts (1), server/private-share.ts (1), server/redact.ts (1).
- Key files: server/phone-secret.ts, server/private-scope-key.ts, server/private-screen-capture.ts, server/private-share.ts, server/redact.ts, server/vault/fill.ts, server/vault/request.ts, server/vault/routes.ts, server/vault/runtime.ts, server/vault/store.ts.
- Existing tests: 15 files (13 vitest unit and integration, 2 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: scripts/verify-vault-fill.ts, scripts/verify-native-vault.mjs, docs/verification/connection-credentials.md.

#### skills-addons-hooks: Skills, add-ons, harness import, hooks and anti-slop/spec-to-ship checks

Category: feature. Skill library, learn, fetch and addons; add-on updates (daily check); harness import from other tools; rtk rewrite; copy lint (anti-slop) and Spec to Ship gates; installers.

- Files: 60 source, 45 tests. Main locations: server/harness-import (21), server/jev (8), server/anti-slop (6), server/spec-to-ship (5), server/routes (2), server/addon-updates.ts (1), server/addons.ts (1), server/app-installers.ts (1).
- Key files: server/addon-updates.ts, server/addons.ts, server/anti-slop/checker.ts, server/anti-slop/cli.ts, server/anti-slop/copy-gate.ts, server/anti-slop/lists.ts, server/anti-slop/markdown.ts, server/anti-slop/rewrite-pass.ts, server/app-installers.ts, server/bundled-npm.ts, server/caddy.ts, server/colima-docker.ts, server/custom-domain.ts, server/harness-import/adapters.ts and 46 more in the JSON.
- Existing tests: 45 files (39 vitest unit and integration, 6 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/addons.md, scripts/sync-ui-skills.mjs, scripts/jev-eval.ts, scripts/import-harness.ts.

#### webhooks-slack: Webhooks, hosted Slack and external rooms

Category: connector. Webhook ingress and prompt, webhook routes, hosted Slack management, external room and runtime.

- Files: 8 source, 12 tests. Main locations: server/calendar-calls.ts (1), server/external-room.ts (1), server/external-runtime.ts (1), server/hosted-slack.ts (1), server/routes (1), server/webhook-ingress.ts (1), server/webhook-prompt.ts (1), server/webhooks.ts (1).
- Key files: server/calendar-calls.ts, server/external-room.ts, server/external-runtime.ts, server/hosted-slack.ts, server/routes/hosted-slack.ts, server/webhook-ingress.ts, server/webhook-prompt.ts, server/webhooks.ts.
- Existing tests: 12 files (9 vitest unit and integration, 3 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/hosted-slack-management.md, docs/verification/external-runtime.md, scripts/testing/slack-management-ui.e2e.test.ts.

#### cloudflare-control-plane: Cloudflare control plane and Supabase team-room backend

Category: connector. cloudflare/control-plane worker and supabase/atomic-rooms migrations and functions.

- Files: 49 source, 2 tests. Main locations: cloudflare/control-plane/src (9), supabase/atomic-rooms/functions (8), cloudflare/control-plane/migrations (5), supabase/atomic-rooms/migrations (3), supabase/atomic-rooms/tests (2), cloudflare/control-plane/.dev.vars.example (1), cloudflare/control-plane/README.md (1), cloudflare/control-plane/package.json (1).
- Key files: cloudflare/control-plane/src/auth.ts, cloudflare/control-plane/src/cloudflare-api.ts, cloudflare/control-plane/src/config.ts, cloudflare/control-plane/src/email.ts, cloudflare/control-plane/src/endpoints.ts, cloudflare/control-plane/src/http.ts, cloudflare/control-plane/src/index.ts, cloudflare/control-plane/src/installations.ts, cloudflare/control-plane/src/otp-rate-limit.ts, cloudflare/control-plane/test/setup.ts, cloudflare/control-plane/vitest.config.ts, supabase/atomic-rooms/functions/rooms-api/channel-identity.ts, supabase/atomic-rooms/functions/rooms-api/channel-repository.ts, supabase/atomic-rooms/functions/rooms-api/index.ts and 35 more in the JSON.
- Existing tests: 2 files (0 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: real app: docs/verification/cloud-preview.md, scripts/verify-cloud-preview.ts.

#### mcp-server-and-control: MCP server for Atomic and control-omb verification surface

Category: connector. scripts/mcp-server.ts and control-omb (the verification control surface), built Chibitek MCP remote, resources/mcp-remote.

- Files: 82 source, 2 tests. Main locations: public/mcp-icons/README.md (1), public/mcp-icons/airtable.svg (1), public/mcp-icons/apollo.svg (1), public/mcp-icons/asana.svg (1), public/mcp-icons/atlassian.svg (1), public/mcp-icons/attio.svg (1), public/mcp-icons/brex.svg (1), public/mcp-icons/buildkite.svg (1).
- Key files: scripts/build-chibitek-mcp-remote.mjs, scripts/control-omb.ts, scripts/mcp-server.ts and 79 more in the JSON.
- Existing tests: 2 files (0 vitest unit and integration, 1 vitest e2e against a fake-engine server, 0 node-test, 2 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/README.md, docs/mcp-server.md.

### Thursday

#### routines: Routines and schedules (cron, daily, Mochii sync, wake)

Category: routine. Routine store and tick (10s), cron/daily schedule, tick guard, prompt escaping, tool problem reporting, run requests, Mochii routine sync (5 min pass), Electron routine wake (60s poll), routine runs and results destination.

- Files: 9 source, 13 tests. Main locations: electron/routine-wake.mjs (1), server/routine-daily-schedule.ts (1), server/routine-mochii-sync.ts (1), server/routine-prompt-escape.ts (1), server/routine-requests.ts (1), server/routine-tick-guard.ts (1), server/routine-tool-problems.ts (1), server/routines.ts (1).
- Key files: electron/routine-wake.mjs, server/routine-daily-schedule.ts, server/routine-mochii-sync.ts, server/routine-prompt-escape.ts, server/routine-requests.ts, server/routine-tick-guard.ts, server/routine-tool-problems.ts, server/routines.ts, server/workspace-time-zone.ts.
- Existing tests: 13 files (8 vitest unit and integration, 4 vitest e2e against a fake-engine server, 1 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: docs/verification/routines.md, scripts/verify-routines.ts, scripts/testing/cron-routines-ui.e2e.test.ts, scripts/testing/routine-run-feedback-ui.e2e.test.ts, docs/verification/interval-restrictions.md.

#### teams-rooms-fleet: Teams, team rooms, fleet and shared workspaces

Category: feature. Team rooms (Supabase realtime, poll 20s, presence), team library, manifest, computers, backups and setup requests, room handoffs/turns/cwd, fleet agent/client/reload, shared deliverables, invited channels, groups.

- Files: 36 source, 57 tests. Main locations: server/team-rooms (8), server/routes (3), server/atomic-backup.ts (1), server/auto-vm-claims.ts (1), server/box-create-idempotency.ts (1), server/box-delete-journal.ts (1), server/box.ts (1), server/cloud-backend.ts (1).
- Key files: server/atomic-backup.ts, server/auto-vm-claims.ts, server/box-create-idempotency.ts, server/box-delete-journal.ts, server/box.ts, server/cloud-backend.ts, server/fleet-agent.ts, server/fleet-cli.ts, server/fleet-client.ts, server/fleet-reload.ts, server/fleet.ts, server/repo-github.ts, server/repo-links.ts, server/repo-worktrees.ts and 22 more in the JSON.
- Existing tests: 57 files (43 vitest unit and integration, 14 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/team-rooms.md, docs/verification/teams.md, docs/verification/team-setup.md, docs/verification/team-access.md, docs/verification/team-backups.md, docs/verification/room-coordination.md, docs/verification/channels.md, docs/verification/invited-channels.md, docs/verification/fleet.md, docs/verification/shared-workspace-governance.md, docs/verification/shared-workspace-trust.md, docs/verification/workspaces.md, scripts/verify-team-backup.ts.

#### computer-use: Computer use, local VMs, containers, browser engine and live view

Category: feature. Computer control and observation, local computer and proxy, local VM lease/run/idle, container and VPS computers, shared computers, remote desktop, screen frames, browser engine/runtime/live/proxy and lifecycle cleanup, private screen capture.

- Files: 32 source, 39 tests. Main locations: server/browser-bundle-release.ts (1), server/browser-engine-release.ts (1), server/browser-engine.ts (1), server/browser-lifecycle-cleanup.ts (1), server/browser-live.ts (1), server/browser-proxy.ts (1), server/browser-runtime.ts (1), server/browser-tool-shape.ts (1).
- Key files: server/browser-bundle-release.ts, server/browser-engine-release.ts, server/browser-engine.ts, server/browser-lifecycle-cleanup.ts, server/browser-live.ts, server/browser-proxy.ts, server/browser-runtime.ts, server/browser-tool-shape.ts, server/cli-terminal.ts, server/computer-control.ts, server/computer-observation.ts, server/computer-stop-names.ts, server/computer-wait.ts, server/container-computer.ts and 18 more in the JSON.
- Existing tests: 39 files (38 vitest unit and integration, 1 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/browser-live.md, scripts/verify-browser-live.ts, docs/verification/computer-wait.md, docs/verification/local-computer-launch.md, docs/verification/group-local-vm.md, scripts/verify-group-vm.ts, docs/verification/podman-firefox.md, scripts/verify-podman-firefox.ts, scripts/smoke-cua.mjs, scripts/testing/browser-recovery-smoke.ts.

#### watch-along-voice: Watch-along, TTS, dictation and voice

Category: feature. Watch-along sessions (frames, transcripts, budget, privacy, kill switches), TTS providers, dictation and speech routes, call view voice.

- Files: 28 source, 29 tests. Main locations: server/watch-along (18), server/tts (7), server/routes (2), server/dictation.ts (1).
- Key files: server/dictation.ts, server/routes/dictation.ts, server/routes/watch-along.ts, server/tts/chatterbox.ts, server/tts/elevenlabs.ts, server/tts/fish.ts, server/tts/grok.ts, server/tts/index.ts, server/tts/speech-text.ts, server/tts/system-voices.ts, server/watch-along/access.ts, server/watch-along/budget.ts, server/watch-along/claims.ts, server/watch-along/detect.ts and 14 more in the JSON.
- Existing tests: 29 files (24 vitest unit and integration, 5 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/bidi.md, scripts/verify-bidi.ts.

#### workspace-backup: Workspace and company backups

Category: routine. Workspace backup archive/copy/policy/secrets/restore and HTTP, scheduled maintenance, company backups (Electron schedule), team backups.

- Files: 13 source, 11 tests. Main locations: electron/company-backup-schedule.d.mts (1), electron/company-backup-schedule.mjs (1), electron/company-backups.d.mts (1), electron/company-backups.mjs (1), server/workspace-backup-archive.ts (1), server/workspace-backup-copy.ts (1), server/workspace-backup-http.ts (1), server/workspace-backup-maintenance.ts (1).
- Key files: electron/company-backup-schedule.mjs, electron/company-backups.mjs, server/workspace-backup-archive.ts, server/workspace-backup-copy.ts, server/workspace-backup-http.ts, server/workspace-backup-maintenance.ts, server/workspace-backup-policy.ts, server/workspace-backup-private.ts, server/workspace-backup-secrets.ts, server/workspace-backup.ts, server/workspace-restore-paths.ts and 2 more in the JSON.
- Existing tests: 11 files (7 vitest unit and integration, 0 vitest e2e against a fake-engine server, 4 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: docs/verification/workspace-backups.md, scripts/verify-workspace-backup.ts, docs/verification/company-backups.md, scripts/verify-company-backups.mjs.

#### cli-and-service: Server CLI (omb/atomic), pairing, service units and fleet CLI

Category: feature. Command line entry, setup wizard (cli-*), pair CLI, service unit/CLI, fleet CLI, setup jobs and logs.

- Files: 14 source, 17 tests. Main locations: server/cli-banner.ts (1), server/cli-browser.ts (1), server/cli-help.ts (1), server/cli-phone-setup.ts (1), server/cli-prompts.ts (1), server/cli-setup.ts (1), server/cli.ts (1), server/openmaus-status-capsule.ts (1).
- Key files: server/cli-banner.ts, server/cli-browser.ts, server/cli-help.ts, server/cli-phone-setup.ts, server/cli-prompts.ts, server/cli-setup.ts, server/cli.ts, server/openmaus-status-capsule.ts, server/pair-cli.ts, server/service-cli.ts, server/service-unit.ts, server/setup-jobs.ts, server/setup-log.ts, server/setup-mode.ts.
- Existing tests: 17 files (15 vitest unit and integration, 2 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/cli-onboarding.md, scripts/control-omb.ts.

#### server-testing-fakes: Server test harness and fakes

Category: tooling. Fake CLIs and servers (claude, codex, acp, pi, agy, MCP), control-plane stub, ports, sse helpers, setup.

- Files: 1 source, 33 tests. Main locations: server/__snapshots__ (1).
- Key files:  and 1 more in the JSON.
- Existing tests: 33 files (6 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/README.md.

### Friday

#### ui-chat: UI: chat view, composer, messages, approvals and cards

Category: feature. ChatView, Composer and queued messages, message actions and reactions, markdown, tool activity, approval and question cards, check-in cards, find bar, thread switcher, replies and mentions.

- Files: 98 source, 70 tests. Main locations: src/components/ActivityRun.tsx (1), src/components/ActivitySection.tsx (1), src/components/ApprovalCard.tsx (1), src/components/ApprovalModeSelector.tsx (1), src/components/AssistantSenderLabel.tsx (1), src/components/AttachmentGallery.tsx (1), src/components/AttachmentPreview.tsx (1), src/components/ChatFindBar.tsx (1).
- Key files: src/components/ActivityRun.tsx, src/components/ActivitySection.tsx, src/components/ApprovalCard.tsx, src/components/ApprovalModeSelector.tsx, src/components/AssistantSenderLabel.tsx, src/components/AttachmentGallery.tsx, src/components/AttachmentPreview.tsx, src/components/ChatFindBar.tsx, src/components/ChatMarkdown.tsx, src/components/ChatNotices.tsx, src/components/ChatView.tsx, src/components/CheckInCard.tsx, src/components/CommandPalette.tsx, src/components/Composer.tsx and 84 more in the JSON.
- Existing tests: 70 files (70 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/chat-ui.md, docs/verification/chat-polish.md, scripts/testing/approval-ui-smoke.cjs, scripts/testing/checkin-cards-ui.e2e.test.ts, scripts/testing/bot-tools-ui.e2e.test.ts, scripts/testing/thinking-timer-ui.e2e.test.ts, scripts/testing/stream-buffer.e2e.test.ts, scripts/testing/direct-coordination-ui.e2e.test.ts.

#### ui-sidebar-navigation: UI: sidebar, navigation, onboarding and setup wizard

Category: feature. Sidebar (chats, channels, tree, pinned grid, attention panel, profile menu), bot picker, new-bot dialog, onboarding welcome/tour/reel, setup wizard and steps, starting screen, what's new, about, update banner.

- Files: 203 source, 108 tests. Main locations: src/components/onboarding (24), src/components/setup (21), src/data/given-names (5), scripts/gen-frontier-defaults.ts (1), scripts/gen-mascot-bodies.ts (1), scripts/gen-phone-providers.ts (1), scripts/mascot-bodies/builders.ts (1), scripts/mascot-bodies/geometry.ts (1).
- Key files: scripts/gen-frontier-defaults.ts, scripts/gen-mascot-bodies.ts, scripts/gen-phone-providers.ts, scripts/mascot-bodies/builders.ts, scripts/mascot-bodies/geometry.ts, scripts/mascot-bodies/raster.ts, scripts/mascot-bodies/sdf.ts, scripts/mascot-bodies/solve.ts, src/App.tsx, src/components/AboutDialog.tsx, src/components/AnimatedChibiMark.tsx, src/components/Avatar.tsx, src/components/AvatarImageGenerator.tsx, src/components/BotInstructionsDialog.tsx and 189 more in the JSON.
- Existing tests: 108 files (108 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/sidebar.md, scripts/verify-sidebar.ts, docs/verification/sidebar-attention.md, docs/verification/onboarding.md, scripts/verify-onboarding-ui.ts, docs/verification/japanese-desktop.md, scripts/verify-japanese-desktop.ts, scripts/testing/sidebar-attention-ui-smoke.cjs, scripts/testing/model-switch-ui-smoke.cjs.

#### ui-settings-engines-accounts: UI: settings, engines and model pickers, accounts, MCP and Marketplace panels

Category: feature. Settings modal and every settings pane (about me, accounts, API keys, engines, models, local models, Claude/Codex sign-in, MCP servers and marketplace, add-ons, vault, PAW, Nexus, webhooks, backups, usage, organization, companion, dictation and voice), bot settings sections.

- Files: 160 source, 110 tests. Main locations: src/components/bot-settings (25), src/components/AboutMeSettings.tsx (1), src/components/AccountsSettings.tsx (1), src/components/AddonsSettings.tsx (1), src/components/ApiKeys.tsx (1), src/components/AppVoiceSettings.tsx (1), src/components/AppleAccountCard.tsx (1), src/components/AutoUpdateSettings.tsx (1).
- Key files: src/components/AboutMeSettings.tsx, src/components/AccountsSettings.tsx, src/components/AddonsSettings.tsx, src/components/ApiKeys.tsx, src/components/AppVoiceSettings.tsx, src/components/AppleAccountCard.tsx, src/components/AutoUpdateSettings.tsx, src/components/BotSettingsDialog.tsx, src/components/ClaudeAccountSettings.tsx, src/components/ClaudeSignIn.tsx, src/components/ClipboardSettings.tsx, src/components/CloudBackendPicker.tsx, src/components/CodexAccountSettings.tsx, src/components/CodexDeviceSignIn.tsx and 146 more in the JSON.
- Existing tests: 110 files (110 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/engines-ui.md, scripts/verify-engines-ui.ts, docs/verification/organization-settings.md, scripts/verify-organization-settings.mjs, docs/verification/server-settings.md, docs/verification/connect-policy.md, docs/verification/startup-tray.md, scripts/verify-startup-tray.mjs.

#### ui-routines-teams-watch: UI: routines, team rooms and map, board, watch-along, call and computer panels

Category: feature. Routines page and calendar, cron editor, team canvas, team rooms, team map, team library, board and brain dump, watch-along views, call views, computer/browser/terminal panels and remote desktop, Android device panel, repos.

- Files: 82 source, 52 tests. Main locations: src/components/watch (10), src/components/routines (7), src/lib/tts (2), src/components/AndroidDevicePanel.tsx (1), src/components/BoardPage.tsx (1), src/components/BrainDumpPage.tsx (1), src/components/BrowserPanel.tsx (1), src/components/BrowserProfilesManager.tsx (1).
- Key files: src/components/AndroidDevicePanel.tsx, src/components/BoardPage.tsx, src/components/BrainDumpPage.tsx, src/components/BrowserPanel.tsx, src/components/BrowserProfilesManager.tsx, src/components/BrowserViewport.tsx, src/components/CallView.tsx, src/components/CanvasComputers.tsx, src/components/CloudScreenPreview.tsx, src/components/ComputerPanel.tsx, src/components/ComputerSharingSettings.tsx, src/components/GroupCallView.tsx, src/components/GroupUsageChip.tsx, src/components/GroupView.tsx and 68 more in the JSON.
- Existing tests: 52 files (52 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/routines.md, docs/verification/team-rooms.md, docs/verification/bot-settings.md, scripts/testing/team-canvas-ui.e2e.test.ts, scripts/testing/team-computers-ui.e2e.test.ts, scripts/testing/team-lifecycle-ui.e2e.test.ts, scripts/testing/team-access-ui.e2e.test.ts, scripts/testing/team-template-ui.e2e.test.ts, scripts/testing/app-csp-ui.e2e.test.ts.

#### ui-shared-and-i18n: Shared types and localization

Category: feature. shared/ (types and logic shared by server, UI and companion) and src/locales (12 locales, generate-locale check), release notes.

- Files: 100 source, 31 tests. Main locations: shared/addons.ts (1), shared/app-csp.ts (1), shared/approval-mode.ts (1), shared/approval-readback.ts (1), shared/ask-question.ts (1), shared/atomic-auto.ts (1), shared/badge-count.ts (1), shared/board.ts (1).
- Key files: shared/addons.ts, shared/app-csp.ts, shared/approval-mode.ts, shared/approval-readback.ts, shared/ask-question.ts, shared/atomic-auto.ts, shared/badge-count.ts, shared/board.ts, shared/bot-avatar.ts, shared/bot-interview.ts, shared/bot-profile.ts, shared/bot-summary.ts, shared/brain-dump.ts, shared/chibi-coordination.ts and 86 more in the JSON.
- Existing tests: 31 files (31 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/localization.md.

### Saturday

#### electron-shell: Electron shell: main process, window, menu, tray, single instance, server supervisor

Category: feature. main.mjs, preload, window state/chrome, menu, system tray, startup screen, single instance, server supervisor and boot probe, utility server stop, diagnostics, feedback, local origin and CSP, desktop server auth, socket QoS, skin overlay.

- Files: 70 source, 56 tests. Main locations: electron/animated-chibi-mark.d.mts (1), electron/animated-chibi-mark.mjs (1), electron/app-permissions.mjs (1), electron/approval-trusted-mode.cjs (1), electron/bundle-process-sweep.d.mts (1), electron/bundle-process-sweep.mjs (1), electron/capabilities.cjs (1), electron/chibitek-defaults.mjs (1).
- Key files: electron/animated-chibi-mark.mjs, electron/app-permissions.mjs, electron/approval-trusted-mode.cjs, electron/bundle-process-sweep.mjs, electron/capabilities.cjs, electron/chibitek-defaults.mjs, electron/data-dir-lease.mjs, electron/desktop-server-auth.cjs, electron/desktop-workspace.cjs, electron/diagnostics.mjs, electron/elevation-confirm.mjs, electron/environments.cjs, electron/feedback.mjs, electron/fixtures/browser-closed-shadow.cjs and 56 more in the JSON.
- Existing tests: 56 files (18 vitest unit and integration, 0 vitest e2e against a fake-engine server, 38 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: docs/verification/startup-tray.md, scripts/verify-startup-tray.mjs, scripts/smoke-app-permissions.mjs, scripts/check-electron.mjs, docs/verification/desktop-server-recovery.md, scripts/verify-server-recovery.mjs, scripts/verify-server-connection.mjs.

#### electron-updater: Desktop updater and release channel

Category: routine. Auto-updater (hourly scheduled check), update busy gate, updater coordinator, update channel and errors, Mac/AppImage/org updater patches.

- Files: 11 source, 9 tests. Main locations: electron/update-busy-gate.mjs (1), electron/update-channel.mjs (1), electron/update-errors.mjs (1), electron/updater-coordinator.mjs (1), electron/updater.mjs (1), scripts/patch-appimage-updater.mjs (1), scripts/patch-mac-updater.mjs (1), scripts/patch-organization-updater.mjs (1).
- Key files: electron/update-busy-gate.mjs, electron/update-channel.mjs, electron/update-errors.mjs, electron/updater-coordinator.mjs, electron/updater.mjs, scripts/patch-appimage-updater.mjs, scripts/patch-mac-updater.mjs, scripts/patch-organization-updater.mjs, scripts/regenerate-blockmaps.mjs, scripts/regenerate-mac-feed.mjs, scripts/release-feed.mjs.
- Existing tests: 9 files (4 vitest unit and integration, 0 vitest e2e against a fake-engine server, 5 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: scripts/smoke-linux-update.mjs, scripts/smoke-deb-upgrade.mjs.

#### electron-native-input: Electron: dictation, speech, clipboard history, watch capture, music lab

Category: feature. Dictation (Mac helper and Windows), speech transcript, clipboard history (500ms poll) and palette/policy/store, watch audio/capture, music lab handoff, Ollama memory, Apple data/intelligence helpers, native/ Swift packages.

- Files: 51 source, 10 tests. Main locations: native/AtomicDictation/Sources (11), native/DictationCore/Sources (11), native/DictationCore/Tests (3), electron/build-apple-data-helper.mjs (1), electron/build-dictation-helper.mjs (1), electron/build-intelligence-helper.mjs (1), electron/build-speech-helper.mjs (1), electron/clipboard-history.mjs (1).
- Key files: electron/build-apple-data-helper.mjs, electron/build-dictation-helper.mjs, electron/build-intelligence-helper.mjs, electron/build-speech-helper.mjs, electron/clipboard-history.mjs, electron/clipboard-policy.mjs, electron/clipboard-preload.cjs, electron/clipboard-store.mjs, electron/dictation-settings.mjs, electron/dictation-store.mjs, electron/dictation-win.mjs, electron/dictation.mjs, electron/music-lab-handoff.mjs, electron/ollama-memory.mjs and 37 more in the JSON.
- Existing tests: 10 files (1 vitest unit and integration, 0 vitest e2e against a fake-engine server, 9 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: scripts/smoke-clipboard.mjs, docs/verification/music-lab-handoff.md.

#### electron-computer-use: Electron: computer use (CUA), computer sharing, Android device, desktop viewer

Category: feature. CUA drivers per OS (mac, windows, linux bundles and runtime), CUA connection, computer sharing lease (1s heartbeat), shared computer access, desktop viewer and permissions, Android device bridge.

- Files: 18 source, 10 tests. Main locations: electron/android-device.mjs (1), electron/computer-sharing.d.mts (1), electron/computer-sharing.mjs (1), electron/cua-connection.cjs (1), electron/cua-linux-bundle.cjs (1), electron/cua-linux-runtime.cjs (1), electron/cua-linux.cjs (1), electron/cua.mjs (1).
- Key files: electron/android-device.mjs, electron/computer-sharing.mjs, electron/cua-connection.cjs, electron/cua-linux-bundle.cjs, electron/cua-linux-runtime.cjs, electron/cua-linux.cjs, electron/cua.mjs, electron/desktop-viewer-permissions.mjs, electron/desktop-viewer.cjs, electron/shared-computer-access.mjs and 8 more in the JSON.
- Existing tests: 10 files (7 vitest unit and integration, 0 vitest e2e against a fake-engine server, 3 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: scripts/smoke-cua.mjs, scripts/smoke-cua-container.mjs, scripts/smoke-cua-win-embedded.mjs, scripts/smoke-cua-x11-input.mjs, docs/computer-use-integration.md.

#### electron-companion-secrets: Electron: companion service, secure credentials, Stiki sign-in, OAuth, MCP secrets

Category: connector. Companion account service/entry/gateway/guardian/tunnel, control-plane client, secure credential stores, native vault, 1Password setup, Stiki sign-in, OAuth accounts, MCP secrets, phone secret identity.

- Files: 20 source, 16 tests. Main locations: electron/companion-account-service.d.mts (1), electron/companion-account-service.mjs (1), electron/companion-entry.mjs (1), electron/companion-origin-gateway.d.mts (1), electron/companion-origin-gateway.mjs (1), electron/companion.mjs (1), electron/control-plane-client.d.mts (1), electron/control-plane-client.mjs (1).
- Key files: electron/companion-account-service.mjs, electron/companion-entry.mjs, electron/companion-origin-gateway.mjs, electron/companion.mjs, electron/control-plane-client.mjs, electron/desktop-companion-client.mjs, electron/mcp-secrets.mjs, electron/native-vault.mjs, electron/oauth-accounts.mjs, electron/onepassword-setup.mjs, electron/phone-secret-identity.mjs, electron/secure-credential-state.mjs, electron/secure-credentials.mjs, electron/secure-store-kind.mjs and 6 more in the JSON.
- Existing tests: 16 files (10 vitest unit and integration, 0 vitest e2e against a fake-engine server, 6 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); Electron node tests: node --test <the domain's electron/*.node-test.mjs files>; real app: scripts/verify-native-vault.mjs, scripts/smoke-phone-relay-auth.cjs, docs/desktop-companion.md.

#### companion-service: Companion server (phone pairing relay, mDNS, tailnet watch)

Category: loop. companion/ package: listener, routes, proxy, origin, mDNS advertise watch, tailnet watch, viewer relay, terminal streams, machine name refresh (5s), phone secret key.

- Files: 21 source, 25 tests. Main locations: companion/README.md (1), companion/package.json (1), companion/src/advertise-watch.ts (1), companion/src/computer-name.ts (1), companion/src/connected-devices.ts (1), companion/src/control.ts (1), companion/src/devices.ts (1), companion/src/endpoints.ts (1).
- Key files: companion/src/advertise-watch.ts, companion/src/computer-name.ts, companion/src/connected-devices.ts, companion/src/control.ts, companion/src/devices.ts, companion/src/endpoints.ts, companion/src/index.ts, companion/src/listener.ts, companion/src/mdns.ts, companion/src/origin.ts, companion/src/phone-secret-key.ts, companion/src/proxy-json.ts, companion/src/proxy.ts, companion/src/routes.ts and 7 more in the JSON.
- Existing tests: 25 files (23 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/android-server-pairing.md, docs/verification/tailscale.md, docs/ios-companion.md, scripts/capture-companion-fixtures.mjs.

### Sunday

#### ios-app: iOS app (Atomic and share extension)

Category: client. SwiftUI iOS app, Tests and UITests, ShareExtension, add-ons, App Store assets.

- Files: 265 source, 133 tests. Main locations: ios/Sources/CompanionCore (84), ios/App/Assets.xcassets (26), ios/Addons/ponytail (8), ios/AppStore/screenshots (7), ios/App/Cards (4), ios/App/Composer (4), ios/AppStore/en-US (4), ios/.gitignore (1).
- Source layout: ios/Sources/CompanionCore (84), ios/App/Assets.xcassets (26), ios/Addons/ponytail (8), ios/AppStore/screenshots (7), ios/App/Cards (4), ios/App/Composer (4), ios/AppStore/en-US (4), ios/.gitignore (1), ios/App/AboutView.swift (1), ios/App/ActivityRunChip.swift (1), ios/App/AgentProfileView.swift (1), ios/App/AnimatedChibiMark.swift (1). Full file list: use git ls-files with the domain patterns in the JSON.
- Existing tests: 133 files (0 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: platform tests: the project's own test runner (Xcode, Gradle, vscode test) as named in the files under the platform folder; real app: docs/ios-companion.md, docs/verification/ios-threads.md, scripts/verify-ios-thread-navigation-ci.sh, scripts/verify-testflight.mjs, scripts/check-ios-keychain.mjs.

#### android-app: Android app

Category: client. Kotlin Android app (app and core modules), Play Store assets.

- Files: 185 source, 126 tests. Main locations: android/app/src (138), android/core/src (24), android/PlayStore/assets (10), android/gradle/wrapper (2), android/.gitignore (1), android/PlayStore/CHECKLIST.md (1), android/PlayStore/README.md (1), android/README.md (1).
- Source layout: android/app/src (138), android/core/src (24), android/PlayStore/assets (10), android/gradle/wrapper (2), android/.gitignore (1), android/PlayStore/CHECKLIST.md (1), android/PlayStore/README.md (1), android/README.md (1), android/app/build.gradle.kts (1), android/build.gradle.kts (1), android/core/build.gradle.kts (1), android/gradle.properties (1). Full file list: use git ls-files with the domain patterns in the JSON.
- Existing tests: 126 files (0 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: platform tests: the project's own test runner (Xcode, Gradle, vscode test) as named in the files under the platform folder; real app: docs/verification/android-threads.md, docs/verification/android-server-pairing.md, docs/verification/android-stream-recovery.md.

#### vscode-extension: VS Code extension

Category: client. vscode/ extension sources, tests and localization.

- Files: 46 source, 18 tests. Main locations: vscode/.gitignore (1), vscode/.vscodeignore (1), vscode/LICENSE (1), vscode/README.md (1), vscode/esbuild.mjs (1), vscode/l10n/bundle.l10n.es.json (1), vscode/l10n/bundle.l10n.ja.json (1), vscode/l10n/bundle.l10n.json (1).
- Key files: vscode/esbuild.mjs, vscode/scripts/package.mjs, vscode/src/atomic.ts, vscode/src/bot-match.ts, vscode/src/chat-model.ts, vscode/src/chat.ts, vscode/src/commands.ts, vscode/src/composer.ts, vscode/src/config.ts, vscode/src/connection.ts, vscode/src/extension.ts, vscode/src/history-store.ts, vscode/src/history.ts, vscode/src/images.ts and 32 more in the JSON.
- Existing tests: 18 files (0 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: platform tests: the project's own test runner (Xcode, Gradle, vscode test) as named in the files under the platform folder; real app: docs/cursor.md.

#### release-packaging: Release, packaging, signing and gate

Category: tooling. gate (typecheck, lint, tests, record), release-* scripts (mac, win, linux, feed, notarize, promote, npm, storage, secrets), package builders, after-pack, signing, build resources, electron-builder, Docker and compose.

- Files: 141 source, 26 tests. Main locations: scripts/oss-export/overlay (2), .agents/skills/verify-omb (1), .agents/skills/windows-release (1), .claude/skills/verify-omb (1), .claude/skills/windows-release (1), .dockerignore (1), .env.example (1), .gitattributes (1).
- Key files: scripts/after-pack.mjs, scripts/apple-signing.mjs, scripts/build-atomic-engine.mjs, scripts/build-mcp-icons.mjs, scripts/build-npm-package.mjs, scripts/build-rtk.mjs, scripts/build-windows-browser-vendor.mjs, scripts/bundle-server.mjs, scripts/bundle-updater.mjs, scripts/clean.mjs, scripts/cua-linux-release.mjs, scripts/cua-mac-arches.mjs, scripts/cua-windows-background.mjs, scripts/gate-record.mjs and 127 more in the JSON.
- Existing tests: 26 files (26 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/releasing.md, scripts/smoke-packaged-server.mjs, scripts/smoke-linux-package.mjs, scripts/smoke-windows-install.mjs, scripts/smoke-windows-wizard.mjs, scripts/smoke-windows-engines.mjs.

#### real-app-verify-and-smoke: Real-app verification and smoke scripts (fixture launcher, verify-*, smoke-*, e2e-*, UI e2e)

Category: tooling. The scripts that drive a real isolated Atomic fixture: scripts/verify-*, smoke-*, e2e-*, scripts/testing/* UI e2e and preview fixtures, plus the docs/verification recipes. This is the layer a daily run uses for real-app checks.

- Files: 206 source, 43 tests. Main locations: docs/verification/evidence (46), docs/verification/assets (11), docs/verification/images (8), docs/verification/README.md (1), docs/verification/addons.md (1), docs/verification/android-server-pairing.md (1), docs/verification/android-stream-recovery.md (1), docs/verification/android-threads.md (1).
- Key files: scripts/e2e-atomic-engine-failed-turn.mjs, scripts/e2e-atomic-engine-failover.mjs, scripts/e2e-server.mjs, scripts/smoke-app-permissions.mjs, scripts/smoke-approval-modes.cjs, scripts/smoke-atomic-engine.mjs, scripts/smoke-clipboard.mjs, scripts/smoke-cua-container.mjs, scripts/smoke-cua-win-embedded.mjs, scripts/smoke-cua-x11-input.mjs, scripts/smoke-cua.mjs, scripts/smoke-handbook.mjs, scripts/smoke-phone-relay-auth.cjs, scripts/verify-avatar-providers.ts and 192 more in the JSON.
- Existing tests: 43 files (4 vitest unit and integration, 18 vitest e2e against a fake-engine server, 0 node-test, 42 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/README.md, scripts/control-omb.ts.

#### quality-ratchets-evals: Quality ratchets, evals and policy checks

Category: tooling. Ratchet baselines and check, skin contrast, locale generation check, copy check, spec check, eval runners/scenarios/scorers, model class baselines, bench scripts, verification docs test.

- Files: 31 source, 29 tests. Main locations: scripts/spikes/watch-along (5), scripts/addon-updates.ts (1), scripts/assistant-tools.ts (1), scripts/bench-observation.ts (1), scripts/bench-turn-prompt.ts (1), scripts/capture-companion-fixtures.mjs (1), scripts/check-electron.mjs (1), scripts/check-ios-keychain.mjs (1).
- Key files: scripts/addon-updates.ts, scripts/assistant-tools.ts, scripts/bench-observation.ts, scripts/bench-turn-prompt.ts, scripts/capture-companion-fixtures.mjs, scripts/check-electron.mjs, scripts/check-ios-keychain.mjs, scripts/check-ratchets.mjs, scripts/check-skin-contrast.mjs, scripts/import-harness.ts, scripts/ios-model-classes.ts, scripts/jev-eval.ts, scripts/model-class-diff.ts, scripts/model-classes-baseline.ts and 17 more in the JSON.
- Existing tests: 29 files (8 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: unit and integration: pnpm vitest run <the domain's test files> (fileParallelism is off by design; run them in batches of 40 or fewer); real app: docs/verification/README.md.

#### assets-and-docs: Docs, brand assets, skills, third-party and public assets

Category: tooling. Documentation (docs/, apps/docs), skills/ bundles, resources/skills and plugins, third_party (rtk, playwright-injected, browser), public assets, paw-seed templates. Reviewed for stale or wrong statements, not run.

- Files: 1659 source, 0 tests. Main locations: resources/skills/ui-library (608), third_party/rtk/source (524), apps/docs/content (49), paw-seed/chibitek/departments (44), resources/plugins/ponytail (21), skills/build-paw/paw-skeleton (21), paw-seed/chibitek/org (13), docs/superpowers/plans (11).
- Source layout: resources/skills/ui-library (608), third_party/rtk/source (524), apps/docs/content (49), paw-seed/chibitek/departments (44), resources/plugins/ponytail (21), skills/build-paw/paw-skeleton (21), paw-seed/chibitek/org (13), docs/superpowers/plans (11), docs/superpowers/specs (11), apps/docs/app (10), docs/ios/native-workspace (8), apps/docs/components (6). Full file list: use git ls-files with the domain patterns in the JSON.
- Existing tests: 0 files (0 vitest unit and integration, 0 vitest e2e against a fake-engine server, 0 node-test, 0 UI e2e and smoke fixtures). Full list: tests in the JSON.
- How to test: real app: none defined; review by reading, and add a recipe if a bug is found here.

## Background loops, timers and retry paths

Each loop is also covered by the domain named in the second column. Review each for cleanup on shutdown (unref and clearInterval), overlap protection (a tick that runs longer than its interval), retry limits and backoff, and error reporting that does not flood incidents.

| Loop | Domain | Source | Interval | Existing tests | How to test |
| --- | --- | --- | --- | --- | --- |
| Turn watchdog sweep | turn-pipeline | server/turn-watchdog.ts | 60s (checkMs set in server/index.ts) | server/turn-watchdog.test.ts | unit: server/turn-watchdog.test.ts; real app: start a fixture with a hanging fake engine and confirm the stuck turn is failed |
| Routine scheduler tick | routines | server/routines.ts | 10s | server/routines.test.ts | unit: server/routines*.test.ts; real app: docs/verification/routines.md |
| Routine to Mochii sync pass | routines | server/routine-mochii-sync.ts | 5 min | server/routine-mochii-sync.test.ts | unit: server/routine-mochii-sync.test.ts |
| Electron routine wake poll | routines | electron/routine-wake.mjs | 60s | electron/routine-wake.node-test.mjs | unit: electron/routine-wake*.test |
| Calendar calls tick | webhooks-slack | server/calendar-calls.ts | 10s | server/calendar-calls.test.ts | unit: server/calendar-calls.test.ts |
| Primary Bot check-in tick | bots-profiles | server/primary-bot.ts | 60s (TICK_MS) | server/primary-bot.e2e.test.ts, server/primary-bot.test.ts | unit: server/primary-bot*.test.ts; real app: docs/verification/check-in-cards.md |
| Engine probe tick (rests, health) | engine-atomic | server/engine-probe.ts | 60s (PROBE_TICK_MS) | none beside the file | GAP: no unit test beside server/engine-probe.ts; add server/engine-probe.test.ts with a fake probe and a fake clock |
| Model levels weekly refresh check | engine-atomic | server/model-levels/index.ts | hourly check, first after 10 min, refresh weekly | server/model-levels/aa-scale.test.ts, server/model-levels/chibitek-rankings.test.ts, server/model-levels/classes.test.ts, server/model-levels/model-ids.test.ts, server/model-levels/model-levels.test.ts, server/model-levels/rankings-build.test.ts | unit: server/model-levels/*.test.ts |
| Add-on update check | skills-addons-hooks | server/addon-updates.ts, server/index.ts | check every 24h (ADDON_CHECK_INTERVAL_MS) with a 6h timer | server/addon-updates.test.ts, server/index.test.ts | unit: server/addon-updates.test.ts |
| Team rooms poll and presence heartbeat | teams-rooms-fleet | server/team-rooms/service.ts, server/team-rooms/realtime.ts | poll 20s, presence heartbeat, realtime heartbeat 25s | server/team-rooms.e2e.test.ts, server/team-rooms/channel-identity.test.ts, server/team-rooms/channel-repository.test.ts, server/team-rooms/installation.test.ts, server/team-rooms/presence-heartbeat.test.ts, server/team-rooms/team-rooms.test.ts | unit: server/team-rooms/*.test.ts; real app: docs/verification/team-rooms.md |
| Room handoffs tick | teams-rooms-fleet | server/index.ts | 250ms | server/index.test.ts | unit: server/room-handoffs.test.ts; real app: docs/verification/room-coordination.md |
| Fleet reload nudge poll | teams-rooms-fleet | server/fleet-reload.ts | 2s (default pollMs) | server/fleet-reload.e2e.test.ts, server/fleet-reload.test.ts | unit: server/fleet-reload.test.ts; real app: docs/verification/fleet.md |
| Ready-for-you backlog sweep | bots-profiles | server/ready-sweep.ts | 6h | server/ready-sweep.test.ts | unit: server/ready-sweep.test.ts; real app: docs/verification/ready-queue.md |
| Thread event log retention sweep | threads-messages | server/index.ts, server/thread-log-rotation.ts | 24h | server/index.test.ts, server/thread-log-rotation.test.ts | unit: server/thread-log-rotation.test.ts |
| Decision log prune | threads-messages | server/index.ts, server/decision-log.ts | 6h | server/index.test.ts, server/decision-log.test.ts | unit: server/decision-log.test.ts |
| Delegation expiry sweep | approvals-governance | server/index.ts, server/delegations.ts | 1h (DELEGATION_SWEEP_MS) | server/index.test.ts, server/delegations.test.ts | unit: server/delegations.test.ts |
| PAW change round and Nexus sync | memory-nexus-paw | server/index.ts | change round 5 min, sync 30 min | server/index.test.ts | unit: server/paw/*.test.ts; real app: docs/verification/nexus-memory.md |
| Nexus write-back outbox retry with backoff | memory-nexus-paw | server/nexus-memory/outbox.ts, server/nexus-memory/backoff.ts | event driven with backoff | server/nexus-memory/backoff.test.ts, server/nexus-memory/client-link.test.ts, server/nexus-memory/client-stable.test.ts, server/nexus-memory/client.test.ts, server/nexus-memory/import-offer.test.ts, server/nexus-memory/nexus-memory.test.ts, server/nexus-memory/nexus-writeback.e2e.test.ts, server/nexus-memory/readback-cold-bridge.test.ts, server/nexus-memory/retire.test.ts, server/nexus-memory/rules.test.ts | unit: server/nexus-memory/*.test.ts; real app: docs/verification/nexus-memory.md |
| Local VM browser backup | workspace-backup | server/index.ts, server/atomic-backup.ts | 60 min (BROWSER_BACKUP_INTERVAL_MS) | server/index.test.ts, server/atomic-backup.test.ts | unit: server/atomic-backup.test.ts |
| Company backup schedule (Electron) | workspace-backup | electron/company-backup-schedule.mjs | schedule | electron/company-backup-schedule.node-test.mjs | unit: electron/company-backup-schedule.node-test.mjs |
| Personal MDM refresh | approvals-governance | server/index.ts | 5 min | server/index.test.ts | unit: server/managed-policy*.test.ts |
| Workspace access revalidation | approvals-governance | server/index.ts | 10s | server/index.test.ts | real app: docs/verification/shared-workspace-trust.md |
| Bot summary retry | bots-profiles | server/bot-summary.ts | 30 min (default retryMs) | server/bot-summary.test.ts | unit: server/bot-summary.test.ts |
| Browser live viewer heartbeat | computer-use | server/browser-live.ts | 10s | server/browser-live.test.ts | unit: server/browser-live.test.ts; real app: docs/verification/browser-live.md |
| Screen frame source | computer-use | server/screen-frame-source.ts | caller-set intervalMs | server/screen-frame-source.test.ts | unit: server/screen-frame*.test.ts |
| Terminal and SSE keepalives | computer-use | server/routes/terminal.ts, server/index.ts | terminal 25s, SSE 15s (OMB_SSE_HEARTBEAT_MS overrides) | server/routes/terminal.test.ts, server/routes/accounts.test.ts, server/routes/board.test.ts, server/routes/dictation.test.ts, server/routes/hosted-slack.test.ts, server/routes/jev.test.ts, server/routes/local-models.test.ts, server/routes/message-file.test.ts, server/routes/model-levels.test.ts, server/routes/nexus-import-offer.test.ts, server/routes/personal-bot.test.ts, server/routes/provider-accounts.test.ts, server/routes/repos.test.ts, server/routes/setup.test.ts, server/routes/table.test.ts, server/routes/thread-images.test.ts, server/routes/thread-stop.test.ts, server/routes/watch-along.test.ts, server/index.test.ts | unit: server/routes/terminal.test.ts |
| MCP turn stop poll | turn-pipeline | server/mcp-turn.ts | 250ms | server/mcp-turn.test.ts | unit: server/mcp-turn.test.ts |
| Connector discovery retry and recovery | connectors-mcp | server/mcp-turn.ts, server/mcp-recovery.ts, server/mcp-health.ts, server/drivers/claude-mcp-recovery.ts, server/drivers/codex-mcp-recovery.ts | up to 3 attempts before a turn starts (waiting notice in server/index.ts near line 15559), then an incident | server/mcp-turn.test.ts, server/mcp-recovery.test.ts, server/mcp-health.test.ts, server/drivers/claude-mcp-recovery.test.ts, server/drivers/agents-catalog-wire.test.ts, server/drivers/agents-catalog.test.ts, server/drivers/agents-proxy.test.ts, server/drivers/agents-result.test.ts, server/drivers/antigravity-lifecycle.test.ts, server/drivers/antigravity-runtime.test.ts, server/drivers/antigravity.test.ts, server/drivers/apple-intelligence.test.ts, server/drivers/boxagent.test.ts, server/drivers/chat-box-tools.test.ts, server/drivers/chat-images.test.ts, server/drivers/chat-mcp-tools.test.ts, server/drivers/chat-text-only.test.ts, server/drivers/chat-tool-approval.test.ts, server/drivers/claude-accounts.test.ts, server/drivers/claude-auth.test.ts, server/drivers/claude-catalog.test.ts, server/drivers/claude-elicitation.test.ts, server/drivers/claude-login-auth.test.ts, server/drivers/claude-plan.test.ts, server/drivers/claude-result-auth.test.ts, server/drivers/claude.test.ts, server/drivers/codex-catalog.test.ts, server/drivers/codex-device-auth.test.ts, server/drivers/codex-elicitation.test.ts, server/drivers/codex-identity.test.ts, server/drivers/codex-image.test.ts, server/drivers/codex-instructions.test.ts, server/drivers/codex-mcp-names.test.ts, server/drivers/codex-mcp-recovery.test.ts, server/drivers/codex-personal.test.ts, server/drivers/codex-plan.test.ts, server/drivers/codex.test.ts, server/drivers/dweb-proxy.test.ts, server/drivers/github-copilot.test.ts, server/drivers/grok.test.ts, server/drivers/hermes-context-floor.test.ts, server/drivers/local-inject-matrix.test.ts, server/drivers/local-inject-test-hosts.test.ts, server/drivers/local-inject.test.ts, server/drivers/minimax.test.ts, server/drivers/mistral.test.ts, server/drivers/muse-code-login.test.ts, server/drivers/muse-code.test.ts, server/drivers/native.test.ts, server/drivers/ollama-cloud.test.ts, server/drivers/openai-chat-tools.test.ts, server/drivers/openai-chat.test.ts, server/drivers/openai-compat-idle.test.ts, server/drivers/openai-compat.test.ts, server/drivers/openrouter-hf.test.ts, server/drivers/permission-broker-hold.test.ts, server/drivers/phone-proxy.test.ts, server/drivers/pi-mcp-extension.test.ts, server/drivers/pi.test.ts, server/drivers/prompt-shape.test.ts, server/drivers/retry.test.ts, server/drivers/session-allow-key.test.ts, server/drivers/vibe-login.test.ts, server/drivers/volatile-notes.test.ts | unit: server/mcp-recovery.test.ts; real app: docs/verification/mcp-discovery-recovery.md and mcp-catalog-recovery.md (this loop caused the 0.1.222 connector loop) |
| Engine failover and turn retry | engine-atomic | server/engine-failover.ts, server/drivers/retry.ts, server/model-fallback-repair.ts | per failed turn | server/engine-failover.e2e.test.ts, server/engine-failover.test.ts, server/drivers/retry.test.ts, server/drivers/agents-catalog-wire.test.ts, server/drivers/agents-catalog.test.ts, server/drivers/agents-proxy.test.ts, server/drivers/agents-result.test.ts, server/drivers/antigravity-lifecycle.test.ts, server/drivers/antigravity-runtime.test.ts, server/drivers/antigravity.test.ts, server/drivers/apple-intelligence.test.ts, server/drivers/boxagent.test.ts, server/drivers/chat-box-tools.test.ts, server/drivers/chat-images.test.ts, server/drivers/chat-mcp-tools.test.ts, server/drivers/chat-text-only.test.ts, server/drivers/chat-tool-approval.test.ts, server/drivers/claude-accounts.test.ts, server/drivers/claude-auth.test.ts, server/drivers/claude-catalog.test.ts, server/drivers/claude-elicitation.test.ts, server/drivers/claude-login-auth.test.ts, server/drivers/claude-mcp-recovery.test.ts, server/drivers/claude-plan.test.ts, server/drivers/claude-result-auth.test.ts, server/drivers/claude.test.ts, server/drivers/codex-catalog.test.ts, server/drivers/codex-device-auth.test.ts, server/drivers/codex-elicitation.test.ts, server/drivers/codex-identity.test.ts, server/drivers/codex-image.test.ts, server/drivers/codex-instructions.test.ts, server/drivers/codex-mcp-names.test.ts, server/drivers/codex-mcp-recovery.test.ts, server/drivers/codex-personal.test.ts, server/drivers/codex-plan.test.ts, server/drivers/codex.test.ts, server/drivers/dweb-proxy.test.ts, server/drivers/github-copilot.test.ts, server/drivers/grok.test.ts, server/drivers/hermes-context-floor.test.ts, server/drivers/local-inject-matrix.test.ts, server/drivers/local-inject-test-hosts.test.ts, server/drivers/local-inject.test.ts, server/drivers/minimax.test.ts, server/drivers/mistral.test.ts, server/drivers/muse-code-login.test.ts, server/drivers/muse-code.test.ts, server/drivers/native.test.ts, server/drivers/ollama-cloud.test.ts, server/drivers/openai-chat-tools.test.ts, server/drivers/openai-chat.test.ts, server/drivers/openai-compat-idle.test.ts, server/drivers/openai-compat.test.ts, server/drivers/openrouter-hf.test.ts, server/drivers/permission-broker-hold.test.ts, server/drivers/phone-proxy.test.ts, server/drivers/pi-mcp-extension.test.ts, server/drivers/pi.test.ts, server/drivers/prompt-shape.test.ts, server/drivers/session-allow-key.test.ts, server/drivers/vibe-login.test.ts, server/drivers/volatile-notes.test.ts, server/model-fallback-repair.test.ts | unit: server/engine-failover.test.ts, server/drivers/retry.test.ts; e2e: scripts/e2e-atomic-engine-failover.mjs |
| Queued follow-up and steer replay after restart | turn-pipeline | server/steer-queue.ts, server/channel-queue.ts | on boot and per turn | server/steer-queue.test.ts, server/channel-queue.test.ts | unit: server/steer-queue.test.ts; real app: docs/verification/chat-turns.md |
| Clipboard history poll | electron-native-input | electron/clipboard-history.mjs | 500ms | none beside the file | unit: electron/clipboard*.node-test.mjs; smoke: scripts/smoke-clipboard.mjs |
| Updater scheduled check | electron-updater | electron/updater.mjs, electron/update-busy-gate.mjs | hourly | electron/updater.test.mjs, electron/update-busy-gate.node-test.mjs | unit: electron/update*.node-test.mjs |
| Computer sharing lease heartbeat | electron-computer-use | electron/computer-sharing.mjs | 1s | none beside the file | unit: electron/computer-sharing*.test |
| Companion advertise, tailnet and machine-name watchers | companion-service | companion/src/advertise-watch.ts, companion/src/tailnet-watch.ts, companion/src/index.ts | configurable; machine name 5s | none beside the file | unit: companion/test/advertise-watch.test.ts, companion/test/tailnet-watch.test.ts |
| UI live events stream and subscription-bot polling | ui-chat | src/lib/live-events.ts, src/lib/subscription-bots.ts | event stream with reconnect | src/lib/live-events.test.ts | unit: src/lib/live-events.test.ts; real app: docs/verification/chat-ui.md |

## Route and IPC groups

server/routes/README.md says new routes go in route modules and not in server/index.ts; the older /api blocks still live in server/index.ts (about 25,500 lines), which makes that file the highest-risk review target.

| Group | Kind | Count | Where | Domain | Tests |
| --- | --- | --- | --- | --- | --- |
| /api/internal/* | HTTP | about 121 string references, 58 in server/index.ts | server/index.ts (internal gate at ~line 17455, ask-bot, delegate-bot, hook, agents, delegations) | approvals-governance | server/peer-approval.test.ts, server/guarded-messages-api.test.ts, server/http-boundary.e2e.test.ts; real app: docs/verification/peer-approvals.md |
| /api/bots/*, /api/threads/*, /api/groups/*, /api/assistants/* | HTTP | 56 + 6 + 10 + 3 regex routes in server/index.ts | server/index.ts, server/routes/thread-*.ts, personal-bot.ts, subscription-bots.ts, terminal.ts | threads-messages | server/routes/*.test.ts, server/independent-threads-api.test.ts, server/paired-thread-targets-api.test.ts; real app: docs/verification/chat-turns.md |
| /api/auth/*, /api/accounts/*, /api/provider-accounts/* | HTTP | 32 auth references | server/index.ts, server/routes/accounts.ts, provider-accounts.ts | provider-accounts-billing | server/routes/accounts.test.ts, server/routes/provider-accounts.test.ts |
| /api/paw/*, /api/nexus-memory/* | HTTP | 12 + 7 | server/paw/http.ts, server/routes/nexus-memory.ts | memory-nexus-paw | server/paw/*.test.ts, server/routes/nexus-import-offer.test.ts |
| /api/mcp/*, /api/marketplace/* | HTTP | 7 + 1 | server/index.ts, server/routes/mcp-marketplace.ts | connectors-mcp | server/mcp-*.test.ts |
| /api/engine-tiers/*, /api/model-levels/*, /api/local-models/*, /api/opencode/*, /api/engine-owners/* | HTTP | 10 + 1 + 7 + 2 + 2 | server/routes/engine-tiers.ts, model-levels.ts, local-models.ts | engine-atomic | server/routes/model-levels.test.ts, server/routes/local-models.test.ts |
| /api/team-rooms/*, /api/teams/*, /api/team-library/*, /api/team-map/*, /api/team-computers/*, /api/shared-computers/*, /api/computers/* | HTTP | 8 + 5 + 2 + 1 + 1 + 3 + 2 | server/routes/team-rooms.ts, server/index.ts | teams-rooms-fleet | server/team-rooms/*.test.ts; real app: docs/verification/teams.md |
| /api/routines/*, /api/routine-runs/*, /api/calendar-calls/* | HTTP | 4 + 2 + 2 | server/index.ts, server/routines.ts | routines | server/routines*.test.ts; real app: docs/verification/routines.md |
| /api/primary-bot/*, /api/personal-bot/*, /api/bot-defaults/*, /api/bot-interview/* | HTTP | 7 + 9 + 3 + 1 | server/routes/primary-bot.ts, personal-bot.ts, server/index.ts | bots-profiles | server/routes/personal-bot.test.ts |
| /api/watch-along/*, /api/tts/*, /api/dictation/* | HTTP | 9 + 3 + 1 | server/routes/watch-along.ts, dictation.ts, server/tts/ | watch-along-voice | server/routes/watch-along.test.ts, server/routes/dictation.test.ts |
| /api/vault/*, /api/webhooks/*, /api/hosted-slack/* | HTTP | 6 + 3 + hosted slack routes | server/vault/routes.ts, server/webhook-ingress.ts, server/routes/hosted-slack.ts | vault-secrets | server/vault/*.test.ts, server/routes/hosted-slack.test.ts |
| /api/workspace-backup/*, /api/usage/*, /api/settings, /api/config/*, /api/health/*, /api/events, /api/instances/*, /api/pair, /api/decisions/*, /api/admin-activity/* | HTTP | misc: 2, 3, 1, 3, 7, 4, 4, 4, 2, 2 | server/index.ts, server/workspace-backup-http.ts | http-server-core | server/workspace-backup-http.test.ts, server/http-boundary.e2e.test.ts |
| /api/testing/* | HTTP | 3 | server/index.ts (fixture-only routes, internal gate) | server-testing-fakes | server/testing/*.test.ts |
| Electron ipcMain channels (111 handlers): desktop(21) companion(12) company(9) organization(7) update(6) dictation(6) cua(6) watch(5) environments(5) stiki(4) sharing(4) speech(3) perm(3) android(3) misc | IPC | 111 unique channels in electron/main.mjs, updater.mjs, clipboard-history.mjs, android-device.mjs, cua.mjs, local-origin.cjs | electron/*.mjs, electron/preload.cjs (the bridge) | electron-shell | electron/*.node-test.mjs (node --test), preload surface check in electron/preload*.test; real app: launch via pnpm dev:desktop on the MBP |
| Companion HTTP/relay routes (phone pairing, devices, terminal streams) | HTTP | routes.ts and ios-routes tests | companion/src/routes.ts, proxy.ts, viewer-relay.ts | companion-service | companion/test/*.test.ts |
| MCP server tools (scripts/mcp-server.ts) | MCP | tools used by control-omb | scripts/mcp-server.ts, scripts/control-omb.ts | mcp-server-and-control | scripts/testing/control-omb-ui.e2e.test.ts; pnpm control:omb doctor |

## What real-app testing needs

- The isolated fixture: node --experimental-strip-types scripts/control-omb.ts launch (run in the foreground). It uses a temporary data directory and home, a free port pair, and only the repository's fake engine. Never pass the live app's URL to a mutating command.
- The headless UI driver: control-omb ui launch downloads a pinned agent-browser and Chrome for Testing into .omb-scratch/verify-tools (size and SHA-256 checked) and drives the real renderer by accessible name. This needs network on first run and a machine with enough disk; it is its own Chrome, not the user's.
- Linux box runs: server, fixture, vitest and the headless UI recipes run on a Linux box. Electron-only checks (startup tray, desktop server connection and recovery, updater, CUA permissions, dictation, clipboard, native vault, packaging) need a real Mac or Windows desktop session.
- Not provable headlessly today (per docs/verification/README.md): Settings panes beyond the recipes, sidebar drag and drop, the VM modal, the built-in browser panel and updater UI. Use the Electron or package smoke tests and state the limitation in the finding.
- Secrets: fixtures need none. Anything that would use live accounts (Claude, Codex, Stiki, Nexus, hosted Slack) stays out of the daily run unless a recipe says it uses a local fake.
- Time: the full vitest suite runs files serially and takes a long time; the slice commands keep a daily run bounded. The release gate (pnpm gate) is separate and is run by the release process.

## Known gaps in this first map

- Unit tests are matched to a domain by file name. A test that exercises several domains is listed only under the first domain that matches its name.
- Loop intervals were read from the code at the commit above; values marked as constants in the code can drift, so a run should re-read the constant before reporting an interval bug.
- ios and android lists are summarized by folder in the JSON. Their test runners are not part of the Linux daily run.
