# Client request timeout audit (November 2026)

Every `api(...)` call in `src/` was listed with the TypeScript compiler (454 calls in 128 files) and classified with `defaultApiTimeoutMs` before and after this change. A call that passes its own `timeoutMs` keeps it. A call that passes its own `signal` and no `timeoutMs` manages its own cancellation. A dynamic path is classified when the request runs, by the same rules.

| Ceiling | Calls before | Calls after |
|---|---|---|
| 30 s default | 207 | 149 |
| 10 min long ceiling | 171 | 229 |
| Caller's own `timeoutMs` | 41 | 41 |
| Caller's own `signal` | 18 | 18 |
| Path built at run time | 16 | 16 |
| Method chosen at run time | 1 | 1 |

## Routes moved to the long ceiling

| Route | Why it can take longer than 30 s |
|---|---|
| `PUT`/`PATCH /api/config` | A provider or engine change reloads every provider and stops running engines first. |
| `POST`/`PATCH`/`DELETE /api/provider-accounts[/:id]`, `PUT /api/provider-accounts/:id/key` | Saving an account reloads providers and can check the key with the provider. |
| `PATCH`/`DELETE /api/instances/:id`, `PUT /api/engine-owners/:id` | Changing an engine restarts or stops it. |
| `GET /api/instances` | Reads each engine's install and sign-in state, which runs the engine CLIs. |
| `POST /api/instances/:id/refresh-models` | Asks the provider for its model list. |
| `POST /api/instances/:id/auth/start`, `/complete`, `/sign-out` | Runs the engine's sign-in CLI. |
| `POST /api/nexus-memory/import-offer` | Imports memory over the network. |
| `/api/team-library/catalog`, `/github`, `/teams/:id` | Reads the team library from GitHub. |
| `GET /api/repos/github` | Lists repositories from GitHub. |
| `GET /api/tts/voices` | Asks the voice provider for its voices. |
| `POST /api/repos/worktrees/:id/remove` | Removes a git worktree. |
| `GET /api/search`, `GET /api/usage` | Reads every stored message or usage row. |

`GET /api/nexus-memory` and `PUT /api/nexus-memory/settings` stay at 30 s on purpose: when Nexus is slow the Memory pane shows Retry instead of staying blank.

## Every call

| Method | Route (client path) | Before | After | Call sites |
|---|---|---|---|---|
| POST | `:id/:id` | 30 s | 30 s | 1: components/PayPerUseNotice.tsx:101 |
| POST | `:id/cancel` | 30 s | 30 s | 2: components/ClaudeSignIn.tsx:109, components/CodexDeviceSignIn.tsx:220 |
| POST | `:id/complete` | 30 s | 30 s | 1: components/ClaudeSignIn.tsx:80 |
| POST | `:id/dismiss` | 30 s | 30 s | 1: components/SecretRequestCard.tsx:104 |
| POST | `:id/keep-going` | 30 s | 30 s | 1: components/PayPerUseNotice.tsx:121 |
| GET | `:id/memories` | 30 s | 30 s | 1: lib/bot-memory.ts:71 |
| DELETE | `:id/memories/:id` | 30 s | 30 s | 1: lib/bot-memory.ts:81 |
| PATCH | `:id/memories/:id` | 30 s | 30 s | 1: lib/bot-memory.ts:76 |
| POST | `:id/provided` | 30 s | 30 s | 1: components/SecretRequestCard.tsx:49 |
| POST | `:id/resume` | 30 s | 30 s | 1: components/SecretRequestCard.tsx:60 |
| POST | `:id/save` | 30 s | 30 s | 1: components/SecretRequestCard.tsx:80 |
| POST | `:id/start` | 30 s | 30 s | 2: components/ClaudeSignIn.tsx:64, components/CodexDeviceSignIn.tsx:207 |
| POST | `:id/start` | explicit 120_000 | explicit 120_000 | 1: components/setup/steps/GoogleStep.tsx:52 |
| GET | `:id/status` | 30 s | 30 s | 2: components/ClaudeSignIn.tsx:81, components/ClaudeSignIn.tsx:89 |
| GET | `:id/status` | caller's signal | caller's signal | 1: components/CodexDeviceSignIn.tsx:174 |
| GET | `:id/status` | explicit 10_000 | explicit 10_000 | 1: components/setup/steps/GoogleStep.tsx:61 |
| POST | `/__fixture/drift/:id` | 30 s | 30 s | 1: testing/bot-settings.tsx:72 |
| GET | `/.well-known/openmausbot/environment` | caller's signal | caller's signal | 1: components/TeamCanvas.tsx:113 |
| GET | `/api/accounts` | explicit 30_000 | explicit 30_000 | 1: components/AccountsSettings.tsx:104 |
| GET | `/api/accounts` | 30 s | 30 s | 1: components/setup/steps/GoogleStep.tsx:340 |
| DELETE | `/api/accounts/:id` | 30 s | 30 s | 3: components/AccountsSettings.tsx:262, components/AppleAccountCard.tsx:43, components/setup/steps/GoogleStep.tsx:342 |
| POST | `/api/accounts/apple/families` | explicit 310_000 | explicit 310_000 | 1: components/AppleAccountCard.tsx:40 |
| POST | `/api/accounts/connect` | 10 min | 10 min | 3: components/AccountsSettings.tsx:236, components/BotInterview.tsx:440, components/setup/steps/GoogleStep.tsx:267 |
| DELETE | `/api/accounts/connect/:id` | 10 min | 10 min | 1: components/AccountsSettings.tsx:251 |
| GET | `/api/accounts/connect/:id` | 10 min | 10 min | 3: components/AccountsSettings.tsx:211, components/BotInterview.tsx:444, components/setup/steps/GoogleStep.tsx:271 |
| POST | `/api/addons/:id/install` | 10 min | 10 min | 1: components/AddonsSettings.tsx:62 |
| GET | `/api/admin-activity` | 30 s | 30 s | 1: components/ActivitySection.tsx:71 |
| GET | `/api/assistants` | 30 s | 30 s | 1: components/ConnectedAssistantsSection.tsx:61 |
| PATCH | `/api/assistants/:id` | 30 s | 30 s | 1: components/ConnectedAssistantsSection.tsx:93 |
| POST | `/api/assistants/:id/revoke` | 30 s | 30 s | 1: components/ConnectedAssistantsSection.tsx:88 |
| POST | `/api/assistants/claude-code/connect` | 10 min | 10 min | 1: components/ConnectedAssistantsSection.tsx:85 |
| POST | `/api/assistants/editors/:id/connect` | 10 min | 10 min | 1: components/ConnectedAssistantsSection.tsx:90 |
| GET | `/api/auth/pairing` | 30 s | 30 s | 1: components/ServerPairingCard.tsx:106 |
| POST | `/api/auth/pairing` | 30 s | 30 s | 1: components/ServerPairingCard.tsx:135 |
| GET | `/api/auth/session` | 30 s | 30 s | 1: components/BrowserPanel.tsx:250 |
| GET | `/api/auth/session` | explicit 10_000 | explicit 10_000 | 1: components/onboarding/WelcomeGate.tsx:43 |
| GET | `/api/auth/sessions` | 30 s | 30 s | 2: components/PeopleSection.tsx:229, components/ServerPairingCard.tsx:93 |
| DELETE | `/api/auth/sessions/:id` | 30 s | 30 s | 1: components/ServerPairingCard.tsx:148 |
| POST | `/api/avatar-fixture` | 30 s | 30 s | 1: testing/subscription-avatar.tsx:15 |
| GET | `/api/avatar-subscription` | explicit 15_000 | explicit 15_000 | 1: components/AvatarImageGenerator.tsx:45 |
| GET | `/api/board` | explicit 60_000 | explicit 60_000 | 1: components/BoardPage.tsx:243 |
| GET | `/api/bot-defaults` | 30 s | 30 s | 1: components/NewBotDialog.tsx:95 |
| GET | `/api/bot-interview/context` | explicit 20_000 | explicit 20_000 | 1: components/BotInterview.tsx:127 |
| GET | `/api/bots` | caller's signal | caller's signal | 1: state/store.tsx:2882 |
| GET | `/api/bots` | 30 s | 30 s | 3: state/store.tsx:2987, state/store.tsx:3770, testing/bot-settings.tsx:56 |
| POST | `/api/bots` | 10 min | 10 min | 1: state/store.tsx:3394 |
| DELETE | `/api/bots/:id` | 10 min | 10 min | 1: state/store.tsx:3420 |
| PATCH | `/api/bots/:id` | 10 min | 10 min | 10: components/BrowserProfilesManager.tsx:119, components/Sidebar.tsx:1368, components/Sidebar.tsx:1389, … |
| POST | `/api/bots/:id/active-branch` | 10 min | 10 min | 2: lib/focus-message.ts:32, state/store.tsx:3257 |
| POST | `/api/bots/:id/avatar/generate` | 10 min | 10 min | 1: components/BotProfileAvatarCard.tsx:93 |
| POST | `/api/bots/:id/bot-interview-cards/:id` | 10 min | 10 min | 1: components/BotInterview.tsx:97 |
| POST | `/api/bots/:id/browser/action` | explicit 120_000 | explicit 120_000 | 1: components/BrowserPanel.tsx:53 |
| GET | `/api/bots/:id/claude-connectors` | 30 s | 30 s | 1: lib/subscription-bots.ts:70 |
| PUT | `/api/bots/:id/claude-connectors` | 10 min | 10 min | 1: lib/subscription-bots.ts:83 |
| POST | `/api/bots/:id/computer/:id` | 10 min | 10 min | 1: components/ComputerPanel.tsx:1105 |
| GET | `/api/bots/:id/computer/control` | 10 min | 10 min | 2: components/ComputerPanel.tsx:982, components/LocalVmWorkspace.tsx:71 |
| POST | `/api/bots/:id/computer/control` | 10 min | 10 min | 4: components/ComputerPanel.tsx:1000, components/LocalVmWorkspace.tsx:60, components/remote-desktop-panel.tsx:165, … |
| POST | `/api/bots/:id/computer/join` | 10 min | 10 min | 1: components/remote-desktop-panel.tsx:170 |
| POST | `/api/bots/:id/computer/provision` | 10 min | 10 min | 3: components/ComputerPanel.tsx:611, components/ComputerPanel.tsx:695, components/ComputerPanel.tsx:1183 |
| POST | `/api/bots/:id/computer/remove` | 10 min | 10 min | 1: components/ComputerPanel.tsx:1182 |
| POST | `/api/bots/:id/computer/screenshot` | caller's signal | caller's signal | 1: components/remote-desktop-panel.tsx:120 |
| POST | `/api/bots/:id/computer/viewer-close` | 10 min | 10 min | 1: components/remote-desktop-panel.tsx:187 |
| GET | `/api/bots/:id/history` | 30 s | 30 s | 1: components/BotSettingsDialog.tsx:157 |
| POST | `/api/bots/:id/history/rollback` | 10 min | 10 min | 1: components/BotSettingsDialog.tsx:184 |
| POST | `/api/bots/:id/interrupt` | 10 min | 10 min | 1: state/store.tsx:3570 |
| GET | `/api/bots/:id/local-computer` | 10 min | 10 min | 1: components/ComputerPanel.tsx:927 |
| GET | `/api/bots/:id/local-computer` | caller's signal | caller's signal | 2: components/LocalVmWorkspace.tsx:278, components/LocalVmWorkspace.tsx:319 |
| POST | `/api/bots/:id/local-computer/remove` | 10 min | 10 min | 1: components/ComputerPanel.tsx:1150 |
| POST | `/api/bots/:id/local-computer/run` | 10 min | 10 min | 1: components/ComputerPanel.tsx:1156 |
| GET | `/api/bots/:id/memory` | 30 s | 30 s | 1: lib/memory.ts:69 |
| DELETE | `/api/bots/:id/memory/file` | 10 min | 10 min | 1: lib/memory.ts:97 |
| GET | `/api/bots/:id/memory/file` | 30 s | 30 s | 1: lib/memory.ts:73 |
| GET | `/api/bots/:id/memory/journal` | 30 s | 30 s | 1: lib/memory.ts:101 |
| POST | `/api/bots/:id/memory/journal/:id/revert` | 10 min | 10 min | 1: lib/memory.ts:106 |
| POST | `/api/bots/:id/memory/open` | 10 min | 10 min | 1: lib/memory.ts:112 |
| POST | `/api/bots/:id/messages` | 10 min | 10 min | 5: components/BrainDumpPage.tsx:90, components/NexusImportOffer.tsx:121, components/SubscriptionBotNotice.tsx:46, … |
| POST | `/api/bots/:id/messages/:id/edit` | 10 min | 10 min | 1: state/store.tsx:3250 |
| GET | `/api/bots/:id/model-classes` | 30 s | 30 s | 1: components/ModelPicker.tsx:687 |
| GET | `/api/bots/:id/model-evidence` | 30 s | 30 s | 1: components/ModelDetails.tsx:22 |
| GET | `/api/bots/:id/overview` | 30 s | 30 s | 1: components/BotSettingsDialog.tsx:125 |
| PATCH | `/api/bots/:id/profile` | 10 min | 10 min | 4: components/ChatView.tsx:648, components/ChatView.tsx:1227, components/RemoteAgentSettingsPanel.tsx:41, … |
| POST | `/api/bots/:id/projects` | 10 min | 10 min | 1: state/store.tsx:3548 |
| DELETE | `/api/bots/:id/projects/:id` | 10 min | 10 min | 1: state/store.tsx:3560 |
| PATCH | `/api/bots/:id/projects/:id` | 10 min | 10 min | 1: state/store.tsx:3555 |
| PATCH | `/api/bots/:id/projects/order` | 10 min | 10 min | 1: state/store.tsx:3565 |
| DELETE | `/api/bots/:id/queue/:id` | 10 min | 10 min | 1: state/store.tsx:3156 |
| POST | `/api/bots/:id/queue/:id/steer` | 10 min | 10 min | 1: state/store.tsx:3161 |
| POST | `/api/bots/:id/read` | 10 min | 10 min | 1: state/store.tsx:3439 |
| GET | `/api/bots/:id/skills` | 30 s | 30 s | 1: components/bot-settings/SkillsSection.tsx:87 |
| POST | `/api/bots/:id/skills` | 10 min | 10 min | 1: components/bot-settings/SkillImport.tsx:32 |
| DELETE | `/api/bots/:id/skills/:id` | 10 min | 10 min | 1: components/bot-settings/SkillsSection.tsx:168 |
| GET | `/api/bots/:id/skills/:id` | 30 s | 30 s | 2: components/bot-settings/SkillsSection.tsx:121, components/bot-settings/SkillsSection.tsx:180 |
| PATCH | `/api/bots/:id/skills/:id` | 10 min | 10 min | 2: components/bot-settings/SkillsSection.tsx:126, components/bot-settings/SkillsSection.tsx:147 |
| GET | `/api/bots/:id/slack-management` | explicit 10_000 | explicit 10_000 | 1: components/bot-settings/useSlackManagement.ts:27 |
| GET | `/api/bots/:id/soul` | 30 s | 30 s | 1: components/SoulField.tsx:45 |
| POST | `/api/bots/:id/soul/:id` | 10 min | 10 min | 1: components/SoulField.tsx:63 |
| POST | `/api/bots/:id/summary` | 10 min | 10 min | 1: components/bot-settings/IdentitySection.tsx:136 |
| GET | `/api/bots/:id/system-prompt` | 30 s | 30 s | 1: components/BotSettingsDialog.tsx:134 |
| POST | `/api/bots/:id/tasks` | 10 min | 10 min | 1: components/BrainDumpPage.tsx:86 |
| DELETE | `/api/bots/:id/tasks/:id` | 10 min | 10 min | 1: state/store.tsx:3605 |
| PATCH | `/api/bots/:id/tasks/:id` | 10 min | 10 min | 1: state/store.tsx:3599 |
| POST | `/api/bots/:id/tasks/:id` | 10 min | 10 min | 1: lib/focus-message.ts:24 |
| POST | `/api/bots/:id/tasks/:id/review` | 10 min | 10 min | 2: components/CheckInCard.tsx:19, components/SidebarBotActivity.tsx:66 |
| POST | `/api/bots/:id/terminal` | caller's signal | caller's signal | 1: components/TerminalPanel.tsx:50 |
| POST | `/api/browser-engine/install` | 10 min | 10 min | 1: components/BrowserPanel.tsx:254 |
| GET | `/api/calendar-calls` | 30 s | 30 s | 1: components/RoutineCalendarPage.tsx:1652 |
| POST | `/api/calendar-calls` | 30 s | 30 s | 1: components/RoutineCalendarPage.tsx:1073 |
| DELETE | `/api/calendar-calls/:id` | 30 s | 30 s | 1: components/RoutineCalendarPage.tsx:1475 |
| PATCH | `/api/calendar-calls/:id` | 30 s | 30 s | 2: components/RoutineCalendarPage.tsx:1749, components/RoutineCalendarPage.tsx:1762 |
| POST | `/api/calendar-calls/:id/room` | 30 s | 30 s | 1: components/RoutineCalendarPage.tsx:1462 |
| GET | `/api/cli-candidates` | 10 min | 10 min | 1: components/EnginesSettings.tsx:80 |
| POST | `/api/cli-test` | 10 min | 10 min | 1: components/EnginesSettings.tsx:128 |
| GET | `/api/config` | 30 s | 30 s | 5: components/BrowserProfilesManager.tsx:41, components/PeopleSection.tsx:228, components/ServerPairingCard.tsx:109, … |
| PATCH | `/api/config` | 30 s | 10 min **(changed)** | 10: components/AddonsSettings.tsx:80, components/BrowserProfilesManager.tsx:52, components/McpServersPanel.tsx:902, … |
| PUT | `/api/config` | explicit 10_000 | explicit 10_000 | 4: components/AboutMeSettings.tsx:16, components/onboarding/WelcomeGate.tsx:150, components/setup/SetupWizard.tsx:143, … |
| PUT | `/api/config` | 30 s | 10 min **(changed)** | 17: components/ApiKeys.tsx:267, components/ApiKeys.tsx:399, components/ApiKeys.tsx:477, … |
| PUT | `/api/config` | caller's signal | caller's signal | 4: components/SettingsModal.tsx:310, components/onboarding/GuidedTour.tsx:115, components/onboarding/WelcomeFlow.tsx:149, … |
| PUT | `/api/engine-owners/:id` | 30 s | 10 min **(changed)** | 1: lib/personal-bot.ts:43 |
| GET | `/api/engine-tiers` | 30 s | 30 s | 2: components/EngineTiersSection.tsx:194, state/store.tsx:4026 |
| PUT | `/api/engine-tiers/connection-run-out` | 30 s | 30 s | 1: components/ConnectionRunOutCard.tsx:23 |
| GET | `/api/engine-tiers/engines/:id/rest` | 30 s | 30 s | 1: components/EngineTiersSection.tsx:396 |
| PUT | `/api/engine-tiers/include-free` | 30 s | 30 s | 2: components/FreeModelsCard.tsx:49, components/FreeModelsToggle.tsx:26 |
| DELETE | `/api/engine-tiers/pay-per-use/pause` | 30 s | 30 s | 1: components/EngineTiersSection.tsx:410 |
| GET | `/api/engine-tiers/rebalance` | 10 min | 10 min | 1: components/EngineTiersSection.tsx:498 |
| POST | `/api/engine-tiers/rebalance` | 10 min | 10 min | 1: components/EngineTiersSection.tsx:520 |
| GET | `/api/fleet` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:35 |
| POST | `/api/fleet/upgrade` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:240 |
| POST | `/api/fleet/workspaces` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:100 |
| DELETE | `/api/fleet/workspaces/:id` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:226 |
| POST | `/api/fleet/workspaces/:id/:id` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:209 |
| POST | `/api/fleet/workspaces/:id/users` | 10 min | 10 min | 1: components/WorkspacesSection.tsx:159 |
| POST | `/api/groups` | 10 min | 10 min | 1: state/store.tsx:3446 |
| DELETE | `/api/groups/:id` | 10 min | 10 min | 1: state/store.tsx:3516 |
| PATCH | `/api/groups/:id` | 10 min | 10 min | 3: components/GroupView.tsx:430, components/bot-settings/VisibilitySection.tsx:86, state/store.tsx:3510 |
| POST | `/api/groups/:id/interrupt` | 10 min | 10 min | 1: state/store.tsx:3647 |
| POST | `/api/groups/:id/messages` | 10 min | 10 min | 1: state/store.tsx:3468 |
| DELETE | `/api/groups/:id/queue/:id` | 10 min | 10 min | 1: state/store.tsx:3179 |
| POST | `/api/groups/:id/queue/:id/steer` | 10 min | 10 min | 1: state/store.tsx:3184 |
| POST | `/api/groups/:id/read` | 10 min | 10 min | 1: state/store.tsx:3441 |
| PATCH | `/api/groups/:id/setup` | 10 min | 10 min | 1: components/GroupView.tsx:613 |
| POST | `/api/groups/:id/tasks` | 10 min | 10 min | 1: state/store.tsx:3615 |
| DELETE | `/api/groups/:id/tasks/:id` | 10 min | 10 min | 1: state/store.tsx:3639 |
| PATCH | `/api/groups/:id/tasks/:id` | 10 min | 10 min | 2: state/store.tsx:3625, state/store.tsx:3633 |
| POST | `/api/groups/:id/tasks/:id` | 10 min | 10 min | 2: lib/focus-message.ts:28, state/store.tsx:3620 |
| POST | `/api/harness-import/:id/apply` | 10 min | 10 min | 1: components/HarnessImport.tsx:320 |
| POST | `/api/harness-import/:id/preview` | 10 min | 10 min | 2: components/HarnessImport.tsx:271, components/HarnessImport.tsx:295 |
| GET | `/api/harness-import/sources` | 10 min | 10 min | 1: components/HarnessImport.tsx:246 |
| GET | `/api/hipaa` | 30 s | 30 s | 1: components/DictationSettings.tsx:332 |
| PUT | `/api/hipaa` | 30 s | 30 s | 1: components/DictationSettings.tsx:339 |
| GET | `/api/instances` | caller's signal | caller's signal | 1: components/onboarding/beats/EnginesBeat.tsx:80 |
| GET | `/api/instances` | 30 s | 10 min **(changed)** | 2: components/setup/steps/ConnectStep.tsx:588, state/store.tsx:3695 |
| GET | `/api/instances` | explicit 60_000 | explicit 60_000 | 1: state/store.tsx:4063 |
| DELETE | `/api/instances/:id` | 30 s | 10 min **(changed)** | 1: components/ClaudeAccountSettings.tsx:124 |
| PATCH | `/api/instances/:id` | 30 s | 10 min **(changed)** | 2: components/EnginesSettings.tsx:111, components/EnginesSettings.tsx:256 |
| POST | `/api/instances/:id/auth/complete` | 30 s | 10 min **(changed)** | 1: components/EngineSetup.tsx:311 |
| POST | `/api/instances/:id/auth/sign-out` | 30 s | 10 min **(changed)** | 2: components/ClaudeAccountSettings.tsx:139, components/CodexAccountSettings.tsx:36 |
| POST | `/api/instances/:id/auth/start` | 30 s | 10 min **(changed)** | 1: components/EngineSetup.tsx:297 |
| POST | `/api/instances/:id/claude-update` | 10 min | 10 min | 1: components/EnginesSettings.tsx:272 |
| PATCH | `/api/instances/:id/icon` | 30 s | 30 s | 1: components/ProviderIconPicker.tsx:65 |
| POST | `/api/instances/:id/install` | 10 min | 10 min | 2: components/EngineSetup.tsx:172, components/EngineSetup.tsx:288 |
| POST | `/api/instances/:id/refresh-models` | 30 s | 10 min **(changed)** | 1: state/store.tsx:4073 |
| GET | `/api/jev/answer-checks` | 10 min | 10 min | 1: components/JevAnswerChecksCard.tsx:33 |
| PUT | `/api/jev/answer-checks` | 10 min | 10 min | 1: components/JevAnswerChecksCard.tsx:46 |
| POST | `/api/keys/test` | 10 min | 10 min | 2: components/ApiKeys.tsx:290, components/ProviderAccounts.tsx:120 |
| POST | `/api/keys/test` | explicit 30_000 | explicit 30_000 | 2: components/setup/steps/ApiKeysStep.tsx:46, components/setup/steps/ConnectStep.tsx:512 |
| DELETE | `/api/local-models` | 10 min | 10 min | 1: components/LocalModelsSettings.tsx:415 |
| GET | `/api/local-models` | 10 min | 10 min | 1: components/LocalModelsSettings.tsx:363 |
| GET | `/api/local-models` | explicit 15_000 | explicit 15_000 | 1: components/setup/steps/LocalAiStep.tsx:193 |
| GET | `/api/mcp/detected` | 30 s | 30 s | 1: components/McpImportDetected.tsx:74 |
| POST | `/api/mcp/detected/import` | 10 min | 10 min | 1: components/McpImportDetected.tsx:91 |
| GET | `/api/mcp/servers` | 30 s | 30 s | 2: components/McpServersPanel.tsx:286, lib/mcp-servers.ts:36 |
| DELETE | `/api/mcp/servers/:id` | 30 s | 30 s | 1: components/McpServersPanel.tsx:497 |
| PATCH | `/api/mcp/servers/:id` | 30 s | 30 s | 2: components/McpServersPanel.tsx:402, components/McpServersPanel.tsx:427 |
| POST | `/api/mcp/servers/:id/reconnect` | 10 min | 10 min | 1: components/McpServersPanel.tsx:477 |
| POST | `/api/mcp/servers/:id/secure-argument` | 30 s | 30 s | 1: components/McpServersPanel.tsx:319 |
| POST | `/api/mcp/servers/:id/test` | explicit 200_000 | explicit 200_000 | 1: components/BotInterview.tsx:480 |
| POST | `/api/mcp/servers/:id/test` | 10 min | 10 min | 1: components/McpServersPanel.tsx:451 |
| POST | `/api/mcp/servers/import` | 10 min | 10 min | 1: components/McpServersPanel.tsx:264 |
| GET | `/api/model-levels` | 30 s | 30 s | 1: lib/model-classes.ts:112 |
| GET | `/api/nexus-memory` | 30 s | 30 s | 1: components/NexusMemorySettings.tsx:50 |
| POST | `/api/nexus-memory/flush` | 10 min | 10 min | 1: components/NexusMemorySettings.tsx:95 |
| GET | `/api/nexus-memory/import-offer` | 30 s | 30 s | 1: components/NexusImportOffer.tsx:88 |
| POST | `/api/nexus-memory/import-offer` | 30 s | 10 min **(changed)** | 2: components/NexusImportOffer.tsx:120, components/NexusImportOffer.tsx:123 |
| GET | `/api/nexus-memory/items` | 30 s | 30 s | 1: components/NexusMemorySettings.tsx:73 |
| DELETE | `/api/nexus-memory/items/:id/:id` | 30 s | 30 s | 1: components/NexusMemorySettings.tsx:82 |
| PUT | `/api/nexus-memory/settings` | 30 s | 30 s | 1: components/NexusMemorySettings.tsx:62 |
| GET | `/api/paw` | 30 s | 30 s | 1: components/PawSettings.tsx:64 |
| PUT | `/api/paw/about-me` | explicit 10_000 | explicit 10_000 | 1: components/PawSettings.tsx:75 |
| POST | `/api/paw/about-me/resolve` | explicit 30_000 | explicit 30_000 | 1: components/AboutMeSettings.tsx:54 |
| PUT | `/api/paw/interview` | explicit 15_000 | explicit 15_000 | 1: components/setup/SetupWizard.tsx:207 |
| POST | `/api/paw/open` | 30 s | 30 s | 1: lib/bot-memory.ts:94 |
| GET | `/api/paw/suggestable` | 30 s | 30 s | 1: lib/bot-memory.ts:85 |
| POST | `/api/paw/suggestions` | 30 s | 30 s | 1: lib/bot-memory.ts:90 |
| POST | `/api/paw/sync` | explicit 60_000 | explicit 60_000 | 1: components/PawSettings.tsx:88 |
| GET | `/api/personal-bot` | 30 s | 30 s | 1: lib/personal-bot.ts:23 |
| POST | `/api/personal-bot/company-check` | 10 min | 10 min | 1: lib/company-document.ts:53 |
| PUT | `/api/personal-bot/settings` | 30 s | 30 s | 3: components/PersonalBot.tsx:70, components/PersonalBot.tsx:82, components/PersonalBot.tsx:96 |
| POST | `/api/personal-bot/share-to-chibi` | 10 min | 10 min | 1: components/Sidebar.tsx:910 |
| GET | `/api/personal-connections` | 30 s | 30 s | 1: lib/personal-bot.ts:56 |
| PUT | `/api/personal-connections` | 30 s | 30 s | 1: lib/personal-bot.ts:48 |
| PUT | `/api/pins/order` | 30 s | 30 s | 1: components/SidebarPinnedGrid.tsx:65 |
| GET | `/api/primary-bot` | 30 s | 30 s | 2: components/PrimaryBotIntro.tsx:70, components/PrimaryBotSettings.tsx:31 |
| PUT | `/api/primary-bot` | 30 s | 30 s | 1: components/PrimaryBotSettings.tsx:57 |
| POST | `/api/primary-bot/intro` | 10 min | 10 min | 1: components/PrimaryBotIntro.tsx:91 |
| POST | `/api/primary-bot/move` | 30 s | 30 s | 1: components/Sidebar.tsx:1679 |
| POST | `/api/primary-bot/sweep` | explicit 30_000 | explicit 30_000 | 1: components/PrimaryBotSettings.tsx:70 |
| GET | `/api/provider-accounts` | 30 s | 30 s | 3: components/EngineKeyPanel.tsx:53, components/ProviderAccounts.tsx:398, components/SubscriptionCatalog.tsx:239 |
| GET | `/api/provider-accounts` | explicit 10_000 | explicit 10_000 | 2: components/setup/steps/ApiKeysStep.tsx:28, components/setup/steps/ConnectStep.tsx:481 |
| POST | `/api/provider-accounts` | 30 s | 10 min **(changed)** | 2: components/ProviderAccounts.tsx:67, components/ProviderAccounts.tsx:138 |
| DELETE | `/api/provider-accounts/:id` | 30 s | 10 min **(changed)** | 1: components/ProviderAccounts.tsx:260 |
| PATCH | `/api/provider-accounts/:id` | 30 s | 10 min **(changed)** | 3: components/PlanCreditRow.tsx:51, components/ProviderAccounts.tsx:237, components/SubscriptionCatalog.tsx:154 |
| PUT | `/api/provider-accounts/:id/key` | 30 s | 10 min **(changed)** | 1: components/ProviderAccounts.tsx:58 |
| POST | `/api/provider-accounts/:id/test` | 10 min | 10 min | 2: components/ProviderAccounts.tsx:248, components/setup/steps/ConnectStep.tsx:492 |
| GET | `/api/repos` | 30 s | 30 s | 1: lib/repos.ts:38 |
| POST | `/api/repos` | 30 s | 30 s | 2: components/RepoAddMenu.tsx:77, components/Repos.tsx:55 |
| DELETE | `/api/repos/:id` | 30 s | 30 s | 1: components/Repos.tsx:86 |
| POST | `/api/repos/:id/refresh` | 10 min | 10 min | 1: components/Repos.tsx:85 |
| GET | `/api/repos/discover` | 10 min | 10 min | 2: components/RepoAddMenu.tsx:38, components/Repos.tsx:74 |
| GET | `/api/repos/github` | 30 s | 10 min **(changed)** | 1: components/RepoAddMenu.tsx:44 |
| POST | `/api/repos/github/clone` | 10 min | 10 min | 1: components/RepoAddMenu.tsx:88 |
| PATCH | `/api/repos/threads/:id` | 30 s | 30 s | 1: components/Repos.tsx:377 |
| GET | `/api/repos/worktrees/:id` | 30 s | 30 s | 2: components/Repos.tsx:464, components/Repos.tsx:584 |
| POST | `/api/repos/worktrees/:id/pull-request` | 10 min | 10 min | 1: components/Repos.tsx:499 |
| POST | `/api/repos/worktrees/:id/remove` | 30 s | 10 min **(changed)** | 1: components/Repos.tsx:484 |
| POST | `/api/routine-runs/:id/cancel` | 30 s | 30 s | 1: state/store.tsx:3147 |
| POST | `/api/routine-runs/:id/seen` | 30 s | 30 s | 1: state/store.tsx:3150 |
| POST | `/api/routine-runs/seen-all` | 30 s | 30 s | 1: state/store.tsx:3153 |
| GET | `/api/routines` | 30 s | 30 s | 1: state/store.tsx:3709 |
| POST | `/api/routines` | 10 min | 10 min | 2: components/RoutineCalendarPage.tsx:1057, state/store.tsx:3125 |
| DELETE | `/api/routines/:id` | 10 min | 10 min | 1: state/store.tsx:3134 |
| PATCH | `/api/routines/:id` | 10 min | 10 min | 3: components/RoutineCalendarPage.tsx:1743, components/RoutineCalendarPage.tsx:1759, state/store.tsx:3128 |
| POST | `/api/routines/:id/run` | 10 min | 10 min | 1: state/store.tsx:3138 |
| GET | `/api/search` | 30 s | 10 min **(changed)** | 3: components/ChatFindBar.tsx:34, components/CommandPalette.tsx:75, components/SearchResults.tsx:34 |
| GET | `/api/section-context` | 30 s | 30 s | 1: components/TeamMapPage.tsx:129 |
| PUT | `/api/section-context` | 30 s | 30 s | 1: components/TeamMapPage.tsx:154 |
| ? | `/api/settings/custom-domain` | 30 s / 10 min (method varies) | 30 s / 10 min (method varies) | 1: components/CustomDomainSettings.tsx:125 |
| GET | `/api/settings/custom-domain` | caller's signal | caller's signal | 1: components/CustomDomainSettings.tsx:107 |
| GET | `/api/settings/custom-domain` | 30 s | 30 s | 2: components/PeopleSection.tsx:231, components/SignInAccessCard.tsx:54 |
| POST | `/api/setup/engine-test` | explicit 60_000 | explicit 60_000 | 3: components/setup/steps/ConnectStep.tsx:312, components/setup/steps/ConnectStep.tsx:461, components/setup/steps/GoogleStep.tsx:308 |
| POST | `/api/setup/jobs` | explicit 15_000 | explicit 15_000 | 1: components/setup/parts.tsx:266 |
| DELETE | `/api/setup/jobs/:id` | explicit 10_000 | explicit 10_000 | 1: components/setup/parts.tsx:281 |
| GET | `/api/setup/jobs/:id` | explicit 10_000 | explicit 10_000 | 1: components/setup/parts.tsx:238 |
| GET | `/api/setup/machine` | explicit 15_000 | explicit 15_000 | 2: components/setup/steps/ComputersStep.tsx:114, components/setup/steps/LocalAiStep.tsx:192 |
| GET | `/api/setup/model-capabilities` | explicit 10_000 | explicit 10_000 | 1: components/setup/steps/LocalAiStep.tsx:210 |
| GET | `/api/shared-deliverables` | 30 s | 30 s | 1: components/SharedDeliverableSettings.tsx:14 |
| PUT | `/api/shared-deliverables` | 30 s | 30 s | 1: components/SharedDeliverableSettings.tsx:27 |
| DELETE | `/api/sidebar-sections` | 30 s | 30 s | 2: components/Sidebar.tsx:2109, components/TeamMapPage.tsx:389 |
| POST | `/api/sidebar-sections` | 30 s | 30 s | 2: components/Sidebar.tsx:2125, components/TeamMapPage.tsx:298 |
| GET | `/api/subscription-bots` | 30 s | 30 s | 1: lib/subscription-bots.ts:21 |
| GET | `/api/team-computers` | caller's signal | caller's signal | 1: components/CanvasComputers.tsx:120 |
| POST | `/api/team-computers` | 30 s | 30 s | 1: components/CanvasComputers.tsx:199 |
| PATCH | `/api/team-computers/:id` | 30 s | 30 s | 1: components/CanvasComputers.tsx:276 |
| POST | `/api/team-computers/:id/:id` | 30 s | 30 s | 1: components/CanvasComputers.tsx:177 |
| GET | `/api/team-library/catalog` | 30 s | 10 min **(changed)** | 1: components/TeamLibraryPanel.tsx:164 |
| POST | `/api/team-library/github` | 30 s | 10 min **(changed)** | 1: components/TeamLibraryPanel.tsx:254 |
| GET | `/api/team-library/teams/:id` | 30 s | 10 min **(changed)** | 1: components/TeamLibraryPanel.tsx:237 |
| GET | `/api/team-map` | 30 s | 30 s | 1: components/TeamMapPage.tsx:280 |
| GET | `/api/team-rooms` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:50 |
| POST | `/api/team-rooms` | 30 s | 30 s | 2: components/NewTeamRoomDialog.tsx:14, components/TeamRoomsPage.tsx:107 |
| GET | `/api/team-rooms/:id` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:331 |
| POST | `/api/team-rooms/:id/archive` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:393 |
| POST | `/api/team-rooms/:id/bots` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:384 |
| GET | `/api/team-rooms/:id/invites` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:138 |
| POST | `/api/team-rooms/:id/invites` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:144 |
| POST | `/api/team-rooms/:id/leave` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:394 |
| DELETE | `/api/team-rooms/:id/members/:id` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:467 |
| POST | `/api/team-rooms/:id/messages` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:361 |
| POST | `/api/team-rooms/:id/read` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:340 |
| POST | `/api/team-rooms/:id/save-to-nexus` | 10 min | 10 min | 2: components/TeamRoomsPage.tsx:428, components/TeamRoomsPage.tsx:456 |
| DELETE | `/api/team-rooms/bots/:id` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:412 |
| PUT | `/api/team-rooms/bots/:id/share` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:278 |
| DELETE | `/api/team-rooms/invites/:id` | 30 s | 30 s | 1: components/TeamRoomsPage.tsx:153 |
| POST | `/api/team-rooms/join` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:229 |
| POST | `/api/team-rooms/join/preview` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:218 |
| POST | `/api/team-rooms/reconnect` | 10 min | 10 min | 1: components/TeamRoomsPage.tsx:499 |
| POST | `/api/teams/import` | 10 min | 10 min | 2: components/TeamLibraryPanel.tsx:282, components/TeamLibraryPanel.tsx:373 |
| GET | `/api/teams/scout` | 10 min | 10 min | 1: components/TeamLibraryPanel.tsx:317 |
| GET | `/api/teams/scout/directory` | 10 min | 10 min | 1: components/TeamLibraryPanel.tsx:324 |
| POST | `/api/terminal/:id/input` | 10 min | 10 min | 1: components/TerminalPanel.tsx:45 |
| GET | `/api/threads/:id/messages` | 30 s | 30 s | 2: state/store.tsx:3102, testing/emoji-picker.tsx:23 |
| POST | `/api/threads/:id/messages/:id/reactions` | 10 min | 10 min | 1: components/MessageReactions.tsx:20 |
| POST | `/api/threads/:id/respond` | 10 min | 10 min | 3: state/store.tsx:3264, state/store.tsx:3317, state/store.tsx:3343 |
| GET | `/api/tts/voices` | 30 s | 10 min **(changed)** | 1: components/VoiceSettings.tsx:119 |
| GET | `/api/usage` | 30 s | 10 min **(changed)** | 2: components/PeopleSection.tsx:230, components/UsageHistory.tsx:137 |
| GET | `/api/vault` | explicit 15_000 | explicit 15_000 | 1: components/VaultSettings.tsx:30 |
| DELETE | `/api/vault/:id` | explicit 15_000 | explicit 15_000 | 1: components/VaultSettings.tsx:42 |
| POST | `/api/vault/allow-all-bots` | explicit 15_000 | explicit 15_000 | 1: components/VaultSettings.tsx:51 |
| POST | `/api/vault/import` | explicit 60_000 | explicit 60_000 | 1: components/VaultSettings.tsx:67 |
| POST | `/api/watch-along/ask` | 10 min | 10 min | 1: components/watch/WatchAlongView.tsx:113 |
| POST | `/api/watch-along/end` | 30 s | 30 s | 1: components/watch/WatchAlongView.tsx:62 |
| POST | `/api/watch-along/playback` | 30 s | 30 s | 1: components/watch/WatchAlongView.tsx:39 |
| GET | `/api/watch-along/settings` | 30 s | 30 s | 1: components/watch/WatchAlongSettings.tsx:46 |
| PUT | `/api/watch-along/settings` | 30 s | 30 s | 1: components/watch/WatchAlongSettings.tsx:54 |
| GET | `/api/watch-along/state` | 30 s | 30 s | 1: components/watch/WatchAlongView.tsx:48 |
| POST | `/api/watch-along/threads` | 30 s | 30 s | 1: components/watch/start-watch.ts:28 |
| GET | `/api/webhooks` | 30 s | 30 s | 1: state/store.tsx:3716 |
| DELETE | `/api/webhooks/:id` | 30 s | 30 s | 1: components/WebhooksPanel.tsx:243 |
| PATCH | `/api/webhooks/:id` | 30 s | 30 s | 1: components/WebhooksPanel.tsx:254 |
| POST | `/api/webhooks/:id/rotate` | 10 min | 10 min | 1: components/WebhooksPanel.tsx:271 |
| POST | `/api/workspace-backup/client-state` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:273 |
| POST | `/api/workspace-backup/export` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:102 |
| POST | `/api/workspace-backup/preview` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:145 |
| POST | `/api/workspace-backup/restore` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:160 |
| GET | `/api/workspace-backup/saved` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:59 |
| POST | `/api/workspace-backup/saved/import` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:123 |
| POST | `/api/workspace-backup/saved/reveal` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:129 |
| GET | `/api/workspace-backup/status` | 10 min | 10 min | 3: components/WorkspaceBackupSettings.tsx:68, components/WorkspaceBackupSettings.tsx:85, components/WorkspaceBackupSettings.tsx:265 |
| POST | `/api/workspace-backup/upload` | 10 min | 10 min | 1: components/WorkspaceBackupSettings.tsx:139 |
| POST | `EXPR:action.type === "newTask"
            ` | dynamic path | dynamic path | 1: state/store.tsx:3588 |
| GET | `EXPR:base(botId)` | dynamic path | dynamic path | 1: lib/bot-memory.ts:66 |
| ? | `EXPR:editing === "new" ` | dynamic path | dynamic path | 1: components/McpServersPanel.tsx:372 |
| ? | `EXPR:existingCall ` | dynamic path | dynamic path | 1: components/RoutineCalendarPage.tsx:568 |
| ? | `EXPR:instance ` | dynamic path | dynamic path | 1: components/ClaudeAccountSettings.tsx:29 |
| ? | `EXPR:item ` | explicit 15_000 | explicit 15_000 | 1: components/VaultItemForm.tsx:43 |
| ? | `EXPR:owner ` | dynamic path | dynamic path | 1: state/store.tsx:3284 |
| GET | `EXPR:path` | explicit spread:init | explicit spread:init | 1: components/ModelClassesCard.tsx:48 |
| GET | `EXPR:path` | dynamic path | dynamic path | 1: components/RoutineCalendarPage.tsx:1423 |
| PUT | `EXPR:path` | dynamic path | dynamic path | 1: components/EngineTiersSection.tsx:207 |
| ? | `EXPR:rename || managing ` | dynamic path | dynamic path | 1: components/TeamDialog.tsx:52 |
| POST | `EXPR:request.path` | dynamic path | dynamic path | 1: components/EngineKeyPanel.tsx:99 |
| GET | `EXPR:threadPath("computer")` | caller's signal | caller's signal | 1: components/ComputerPanel.tsx:368 |
| GET | `EXPR:threadPath("computer")` | dynamic path | dynamic path | 3: components/ComputerPanel.tsx:579, components/ComputerPanel.tsx:649, components/ComputerPanel.tsx:767 |
| POST | `EXPR:threadPath("computer/join")` | caller's signal | caller's signal | 1: components/ComputerPanel.tsx:1067 |
| POST | `EXPR:threadPath("computer/screenshot")` | caller's signal | caller's signal | 1: components/ComputerPanel.tsx:828 |
| POST | `EXPR:threadPath("computer/viewer-close")` | dynamic path | dynamic path | 1: components/ComputerPanel.tsx:1090 |
| GET | `EXPR:threadPath("local-computer")` | dynamic path | dynamic path | 1: components/ComputerPanel.tsx:518 |
| POST | `EXPR:threadPath("local-computer/screenshot")` | caller's signal | caller's signal | 1: components/ComputerPanel.tsx:887 |
| ? | `EXPR:webhook ` | dynamic path | dynamic path | 1: components/WebhooksPanel.tsx:140 |
