<!-- spec-to-ship: spec -->
# Spec: iPhone workspace in the shared chat module

## Objective

Treat the iPhone as another Atomic workspace. Reuse the remote chat, bot navigation and thread management screens for independent phone execution. Use one compact workspace selector, real machine names and optional nicknames. Keep background activity quiet by default.

## Tech stack

Swift, SwiftUI, CompanionCore, existing Apple Intelligence/downloaded model providers and the existing Ollama client. Desktop naming uses the existing TypeScript configuration and companion metadata. No new dependency or authentication flow.

## Commands

Run `swift test --package-path ios`, `pnpm copy:check`, `git diff --check` and the targeted AtomicUITests with xcodebuild on the isolated simulator. Use a destination rather than overriding the SDK. Archive with the existing signing configuration and verify TestFlight with scripts/verify-testflight.mjs.

## Project structure

PhoneWorkspace in CompanionCore owns persistence and projects into existing state models. Session owns execution and workspace switching. PhoneHomeView routes to ChatListView. ChatView and TaskManagerView remain the shared presentation. The prior standalone views remain available only to explicit DEBUG regression fixtures and the account form.

## Code style

Reuse existing types and provider clients. Keep account and workspace generation checks next to asynchronous completion. Public copy uses plain language and the copy gate.

## Testing strategy

Core tests exercise migration, account isolation, corrupted persistence, folder search and thread mutations. UI tests exercise shared chat sending, new threads, draft restoration, model/account menus, folder creation, first-use routing and cancelled replies. Existing local-chat, activity and composer regressions remain applicable. Inspect screenshots, then verify archive identity/signature and Apple's internal distribution state.

## Boundaries

- **Always:** isolate tests from personal accounts and app data; preserve legacy files and fixed provider endpoints; disclose unavailable phone capabilities.
- **Ask first:** Git push/merge or public release. Recurring internal TestFlight delivery is already authorized.
- **Never:** transfer local-only history to cloud, replace unreadable stores, change authentication/token storage or claim full desktop tool parity from this increment.

## Success criteria

Phone chat uses the same actual views as remote chat. Threads, folders, search, drafts and available model execution work without pairing. Workspace selection is compact and nicknames persist. Stale replies cannot cross threads or workspace/account changes. Tests and visual checks pass before signed internal delivery.

## Open questions

None for this increment. Additional subscription providers, phone tool execution and complete cross-platform capability parity remain later work.
