# Build 27 verification

Source commit: `495ff417104efd209ab80f83f9c4237f5ca100db`.
Branch: `Dev_Erick-ios-chat-continuity`.
Worktree: `/Users/erick/repos/atomic-ios-chat-continuity`.

## Local evidence

- Full CompanionCore suite: 601 tests, zero failures.
- Final LocalChatUITests: 12 tests, zero failures, including relaunch, draft restoration, clearing history and damaged-file protection.
- Simulator build and signed release archive passed.
- Strict deep codesign verification passed.
- Archived bundle: `com.chibitek.atomic.companion`, version `1.0.1`, build `27`.
- Archived executable SHA256: `c9d0255bab8a169bd190e3b74b26208014fba23be968682e8591866c473344ba`.
- Copy gate: 10 configured files checked, zero errors/warnings. Changed Swift copy was also reviewed directly.
- Spec, plan, review and internal ship-record validators passed; diff whitespace check passed.

Archive: `.verification/Atomic-history-27.xcarchive`.
Test logs and upload result: `.verification/history-evidence/`.
The isolated simulator is shut down. No user account key was used in tests.

## Distribution

Xcode upload completed successfully at 16:53:27 EDT on October 16, 2026.
Apple verification at 20:56:07 UTC confirmed VALID, not expired,
IN_BETA_TESTING and explicit Chibitek Internal group membership.
Apple build ID: `56982e37-ac5b-4b39-8822-85299c091cfc`.
The verifier returned `verified: true`; its receipt is
`.verification/history-evidence/testflight.json`.
No Git push, merge or App Store review submission.

## Limits

This saves the current cloud conversation on this iPhone. It is not yet a
multi-conversation library or cross-device history synchronization. Local-only
history remains separate. Different account keys do not inherit earlier cloud
history. Standalone tools and additional providers remain unfinished.

The person's actual Ollama send is still unverified. The existing bug remains
open; simulator persistence evidence does not close it. No Windows or Linux
runtime parity is claimed by this iOS delivery.
