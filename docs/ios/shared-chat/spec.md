<!-- spec-to-ship: spec -->
# Spec: consistent iOS chat and quiet activity

## Objective

Apply Erick's October 16 correction: standalone Ollama and on-device chat use the connected chat's presentation. Hide background activity by default, offer a persistent Settings toggle, and remove oval activity backgrounds.

## Tech stack

Existing SwiftUI, CompanionCore and native dictation. No dependency or new runtime model call.

## Commands

`swift test --package-path ios`, `xcodegen generate --spec ios/project.yml`, isolated `xcodebuild test`, `pnpm copy:check`, `git diff --check`.

## Project structure

Shared presentation lives in ios/App/PhoneChatUI.swift and ChatView.swift. Activity policy remains in CompanionCore/ChatPreferences.swift. Settings and activity receipts reuse existing storage and rendering paths.

## Code style

Reuse the connected TextBubble renderer and header/composer styling. Keep actual provider capabilities explicit. No decorative nonworking controls.

## Testing strategy

Core regression coverage for preference resolution, actionable-card preservation and local transcript adaptation. Isolated UI tests cover preference persistence, activity visibility, composer newline, local/cloud isolation, saved history and navigation. Inspect screenshots before distribution.

## Boundaries

- Always: preserve phone-first navigation, credentials, cancellation and separate local/cloud history.
- Ask first: Git push, merge or changes to authentication architecture.
- Never: test against personal chat data or forward local history to cloud.

Signed internal TestFlight delivery is covered by Erick's standing authorization.

## Success criteria

Shared bubble typography and composer styling appear in standalone chats. Tool activity and streamed reasoning are hidden with no saved preference; explicit existing preferences are respected. Toggle survives relaunch. Enabled receipts wrap without capsule clipping. Approvals, questions and credential cards remain visible.

## Open questions

None for this bounded correction. Full cross-platform feature parity remains separate work.
