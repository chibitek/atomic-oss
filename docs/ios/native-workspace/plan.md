<!-- spec-to-ship: plan -->
# Plan: iPhone as an Atomic workspace

## Goal

Use the actual existing workspace and chat screens for iPhone execution, with one compact workspace menu and recognizable device names.

## Source spec

Erick's October 16 correction in this conversation: local iPhone and remote computers are workspaces in the same module. Sharing bubble styles alone does not satisfy the request.

## Dependency graph

The selector can change independently. Local workspace persistence and actions must be wired before the existing ChatListView, ChatView and thread/model controls can replace separate standalone screens. Source-owned names require desktop configuration and companion metadata before iOS can consume them.

## Tasks

### Workspace selector

- Acceptance: one bounded dropdown; full titles and selected indicator inside; Add workspace; persistent nickname with blank reset. Reuse ComputerNaming for saved computers.
- Verify: core tests, LocalChatUITests nickname persistence/reset, remote navigation UI checks, simulator screenshots.

### Native workspace execution

- Acceptance: same ChatListView, ChatView and thread navigation on iPhone and remote workspaces; real persisted threads, folders, model selection, drafts and generation. Preserve previous histories and provider/account isolation. Unsupported capabilities must have an honest state.
- Verify: isolated persistence/routing/cancellation tests, existing UI tests plus local thread/search/model tests, actual screenshots alongside remote screens.

### Source-owned names

- Acceptance: desktop hostname default; editable nickname in shared desktop settings; changes reach paired clients without changing machine or pairing identity. Phone override takes precedence over source nickname, then hostname.
- Verify: configuration and companion metadata tests, isolated settings verification, iOS metadata compatibility and rename persistence.

### Integrated delivery

- Acceptance: verified signed internal TestFlight build after all requested behavior works.
- Verify: full core suite, simulator build and UI, copy gate, review and Apple processing/internal availability receipt.

## Checkpoints

Current selector patch is only the first task. Build28 is a rejected implementation of the full module requirement. Do not label the feature complete or upload a replacement based on the selector alone. No Git push or merge is authorized.

## Risks

Local and remote state must remain isolated during switching and asynchronous replies. Model changes must not move local-only history to cloud. Source nicknames and phone-only overrides are separate settings. Preserve existing credentials and fixed provider endpoints.

## Local persistence foundation (October 16)

PhoneWorkspace now owns real local threads/folders, drafts, immutable execution/account scopes, search, one-time import of prior conversation snapshots, and atomic protected persistence. It projects into the existing CompanionState/Bot/BotTask/Message types. Three focused tests exercise account/history isolation, migration/reload/corrupt-file handling and folder/deletion behavior; the full core suite passes 608 tests. This foundation is not yet activated by Session or the root screen. Next is the Session runtime adapter, then routing the existing views through it and full UI acceptance. No release from this intermediate state.
