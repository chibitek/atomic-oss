<!-- spec-to-ship: spec -->
# Spec: standalone chat continuity

## Objective

Make the current iPhone cloud conversation survive closing Atomic, including its
unsent draft and model choice. This is the next bounded parity batch authorized
by Erick on October 16, 2026. It does not yet add a multi-conversation library.

## Tech stack

Swift, SwiftUI, Foundation protected atomic file writes, CryptoKit SHA256.
No dependency or runtime model call is added.

## Commands

- `swift test --package-path ios`
- `xcodegen generate --spec ios/project.yml`
- `xcodebuild -project ios/Atomic.xcodeproj -scheme Atomic -destination 'platform=iOS Simulator,id=D4734030-26ED-4501-B3F1-83592EA2360B' -skipMacroValidation -only-testing:AtomicUITests/LocalChatUITests CODE_SIGNING_ALLOWED=NO test`
- `pnpm copy:check`
- `git diff --check`

## Project structure

Core storage and regression tests live in ios/Sources/CompanionCore and
ios/Tests/CompanionCoreTests. SubscriptionChatView owns the observable snapshot.
The legacy pairing screen returns people to the primary phone chat instead of
creating a second state owner for the same saved file.

## Code style

Reuse LocalChatLog and native file protection. Preserve visible save errors
separately from provider errors. Validate the current account again before send.

## Testing strategy

Core tests exercise relaunch, different account keys, missing and corrupt files,
credential exclusion and clearing. The isolated simulator checks draft and
conversation restoration, New conversation, plus the existing local-chat suite.
No personal account or paid model request is used by tests.

## Boundaries

- **Always:** keep local-only and cloud history separate; fail closed on unreadable history; distinguish source checks from device acceptance.
- **Ask first:** Git push, merge, desktop publication, new authentication architecture.
- **Never:** store the account key in the history file, change credential storage, or send prior local-only text to a cloud provider.

The recurring signed internal TestFlight workflow is already authorized.

## Success criteria

The same key restores the conversation, draft and model. A different key starts
empty. A corrupt or protected file does not become a successful empty load and
cannot be overwritten by editing or sending. Disconnect removes saved history.
New conversation clears the saved current chat. Tests, build, signature and
TestFlight processing are independently checked before claiming delivery.

## Open questions

None for this batch. Multiple saved conversations, standalone tools and shared
cross-device history remain later work with separate acceptance checks.
