# Build 28 verification

Source commit: `ec0d211254306458df556bb4ca9395bb43d599b4`.
Branch: `Dev_Erick-ios-quiet-activity`.
Worktree: `/Users/erick/repos/atomic-ios-quiet-activity`.

## Local evidence

- Full CompanionCore suite: 604 tests, zero failures.
- Final build 28 LocalChatUITests: 13 tests, zero failures.
- Build 28 ComposerReturnUITests: one test, zero failures.
- Corrected ActivityVisibilityUITests: one test, zero failures; both hidden and full states rendered and inspected.
- The optional post-upload combined rerun could not launch the simulator test runner (Busy/Application failed preflight checks) and was stopped before assertions ran. Counts above refer to the completed passing runs, not that rerun.
- The combined run initially failed only at fixture startup in the activity test. That test now uses the existing remote-test one-relaunch bootstrap if its preview workspace is absent. It does not skip visibility assertions. Its focused final rerun passed.
- Simulator compilation, signed release archive and strict deep signature verification passed.
- Archived bundle: `com.chibitek.atomic.companion`, version `1.0.1`, build `28`.
- Archived executable SHA256: `5c1c19a09f3e142fc125b8cad94ecfb5da0d21aee973f8e5c1deb3cc222931ed`.
- Copy gate passed for all 10 configured files. Changed Swift copy was reviewed directly. Spec, plan, review, ship-record and diff checks passed.

Archive: `.verification/Atomic-shared-chat-28.xcarchive`.
Logs: `.verification/shared-chat-evidence/`.
The archive was built from the committed application source; subsequent changes before commit were confined to tests and documentation.

## Visual evidence

Exported XCTest screenshots inspected:

- Cloud chat: `.verification/quiet-final-shots/8BCE7497-FF5C-4E2C-A4CB-EAD0E4C3D75C.png`.
- On-device chat: `.verification/quiet-final-shots/5C3F4AB3-86A2-432C-823B-48C572C5F6ED.png`.
- Remote activity enabled: `.verification/activity-verified-shots/D412D2E1-5D0F-49A7-9671-95D10142B77E.png`.
- Remote activity hidden: `.verification/activity-verified-shots/1B72E778-5EEA-4166-9D9A-D372F1085084.png`.

Shared bubbles and composer styling replace the separate plain chat design. Activity text wraps within a rectangular card; its former capsule background is absent. Hidden mode keeps conversational text and the working indicator while removing tool receipts and reasoning. Core checks separately preserve approval, question, credential and user-facing error messages.

## Distribution

Apple accepted the upload at 17:45:23 EDT. Verification at 21:49:22 UTC returned `verified: true`, VALID, not expired, IN_BETA_TESTING and explicit Chibitek Internal membership.
Apple build ID: `70caae13-5d5e-4144-9603-b8b9e137464b`. Receipt: `.verification/shared-chat-evidence/testflight.json`.
Previous build 27 was verified available for rollback at 21:19:33 UTC.

## Limits

This is shared presentation with capability-appropriate controls, not standalone support for every remote tool. No personal provider account, live remote conversation or physical microphone was used for verification. No independent teammate review is claimed. No Git push, merge or App Store review submission.
