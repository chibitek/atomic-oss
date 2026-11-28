# iPhone chat overflow and internal links

Reported October 19, 2026. The supplied screenshot shows the transcript, navigation and composer extending beyond both horizontal edges while the keyboard is visible. A separate screenshot shows internal check-in links rejected as insecure.

Worktree: `/Users/erick/repos/atomic-ios-chat-overflow`, branch `Dev_Erick-ios-chat-overflow`, based on build 32 source `e84dbc56`.

Acceptance: attachments, message text, navigation and composer stay inside the available phone width with the keyboard visible. Internal thread links use existing authenticated thread navigation; other unsupported custom schemes remain blocked.

Internal-link cause: the server emits `chibi://thread/<thread>?bot=<bot>` but the iOS message-link classifier only supports web and file targets. The change parses only the thread route, rejects malformed targets, and dispatches through existing `openThread`.

Verification in progress: 621 CompanionCore tests passed with zero failures, including valid and malformed internal thread targets. Image UI regression test now checks horizontal bounds with keyboard open. No push, merge or release performed.

Layout reproduction: a wide (1200 by 260) version of the existing isolated image fixture makes the unmodified attachment layout fail the keyboard-open bounds assertion: minX -11 is outside screen minX 0. The fix makes the thumbnail an overlay, so fill scaling no longer contributes image aspect-ratio width to parent sizing. The fixture restores its intercepted image client when switching back from the phone workspace; no production transport behavior changed.

With the thumbnail overlay fix applied, `GeneratedImageUITests.testAgentImageLoadsAndOpensFullScreen` passed in 30.315 seconds. This verifies wide-image loading, keyboard-open horizontal bounds, and full-screen image opening. The pre-fix run failed the same bounds assertion. Core test log: `/tmp/atomic-overflow-core.log`; baseline UI log: `/tmp/atomic-overflow-wide-baseline.log`; fixed UI log: `/tmp/atomic-overflow-ui-fixed.log`.

Final targeted UI run: both image/keyboard bounds and compact-header tests passed, 2 tests with 0 failures. Exported screenshot inspected at `.verification/screenshots/68C7099A-50A1-46EB-B197-C218C8850B3A.png`; controls and content remain inside the available view. `git diff --check` passed. This is simulator/source verification, not an installed TestFlight release or a live paired-computer link test.

Release outcome, 2026-10-19: PR304 merged as d6f0213b8be914320f884434beb61fbe76737fe2 and main/Dev_Erick SHA parity verified. Signed iOS 1.0.1 (33) uploaded successfully. App Store Connect build ffdadb3f-b637-40ee-8f71-185364b1084e is VALID, IN_BETA_TESTING, assigned to Chibitek Internal (group 4634d2d7-056f-40e4-9cce-ca0cb75abcda). This supersedes the pre-release status above. Physical-device confirmation remains with the tester.
