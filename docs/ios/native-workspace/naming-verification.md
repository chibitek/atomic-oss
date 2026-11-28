# Workspace selector and naming verification

Verified locally on October 16, 2026. This is the naming increment only. The separate iPhone chat implementation has not yet been replaced by the actual remote workspace module. No new release is approved by this record.

## Behavior

The iOS top row is one bounded workspace menu with full names inside, selection indicators, Add workspace and Rename workspace. The existing phone-only override is retained; the phone itself has a persistent nickname. Desktop General settings now expose a source-owned workspace nickname. Blank resets to the machine name. Names are trimmed, bounded to 80 characters and reject ASCII control characters in the configuration API.

The companion no longer derives its label from the person's profile. It advertises optional `workspaceName` alongside unchanged `computerName` and `tailnetHostName`. An explicit OMB_COMPANION_NAME override still wins. The companion refreshes config every five seconds; failed refreshes retain the last known name. Metadata includes null on reset. iOS stores the source nickname independently, resolves phone override before source nickname before machine name, and preserves machine/pairing identity.

## Checks

- Swift core suite: 605 tests passed after correcting a new test fixture to include the required valid endpoint.
- Simulator app build: BUILD SUCCEEDED; Xcode 27.1, arm64, no SDK override.
- UI tests: three passed in .verification/workspace-picker-ui.xcresult: activity visibility, remote composer Return, phone nickname persistence/reset. These also exercise remote selection through the new menu.
- Companion, renderer state and config regressions: 23 files, 605 tests passed.
- Isolated harness API: nickname save/read/reset and invalid-length rejection passed (one targeted test, 242 unrelated tests skipped). This caught and corrected a missing scalar persistence branch.
- Typecheck, copy gate and git diff check passed.
- Real desktop Settings rendered in the isolated control-omb UI fixture at port 22536: saved Office, closed/reopened Settings, field still Office, no alert. Screenshot inspected: .verification/workspace-nickname-settings.png.
- Remote iOS screenshot inspected: .verification/workspace-picker-screenshots/41169E3F-359C-4C00-9EFA-94656993A0C4.png. It shows one compact selector above the existing remote chat.

## Limits and review

Self-review only; both named peer tasks were interrupted and supplied no review evidence. Correctness checks cover save/reset, compatibility, source/phone precedence and UI navigation. Existing modules are reused; no dependencies added. Names do not change authentication, tokens or routes. Refresh requests have a three-second timeout with a five-second interval. No live user data was mutated. Windows runtime, desktop-to-physical-iPhone propagation and TestFlight availability are not verified. No Git push, merge or upload occurred.

Rollback for this increment: revert the source naming commit and selector commit on the feature branch. Existing optional nickname fields are ignored by older readers; original machine identity and credentials remain intact. Do not ship the full iOS request until the shared workspace module and its acceptance checks are complete.
