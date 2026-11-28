# iOS build 29 verification (native phone workspace)

Date: 2026-10-16. Branch `Dev_Erick-ios-native-workspace`, worktree `/Users/erick/repos/atomic-ios-native-workspace`.

## What changed since build 28

- 7782219b: the phone workspace declares Ollama's `web_search` and `web_fetch` tools and runs the tool loop with the same account key, so cloud models can browse. Regression test `testWebSearchToolCallRunsThroughOllamaAndFeedsTheModel`.
- 799938d1: Interrupt action at the top of the + sheet while a phone turn runs; the composer refuses a second send while that turn is busy; Chibi's avatar uses the ChibiOrchestrator asset on the phone; UI tests wait for the + sheet to leave before opening Thread options.
- eb69b949: build number 29.

## Evidence

| Check | Result |
| --- | --- |
| `swift test` (CompanionCore) | 610 tests, 0 failures |
| `pnpm copy:check` | pass, 10 files, 0 errors |
| UI suites PhoneWorkspace, LocalChat, ComposerReturn, ActivityVisibility | 19 tests passed (`.verification/native-workspace-regress.xcresult`) |
| Archive | `** ARCHIVE SUCCEEDED **` (`.verification/native-workspace-evidence/archive-29.log`) |
| Code signature | `valid on disk`, `satisfies its Designated Requirement`, team signing team redacted, version 1.0.1 (29) |
| Upload | `Upload succeeded` (`.verification/native-workspace-evidence/upload-29.log`) |
| TestFlight | build d6fdf147-fce0-40c2-8faf-09c16255f0a6, processingState VALID, IN_BETA_TESTING, Chibitek Internal membership verified (`verify-testflight-29.json`) |

## Lesson

A UI test runner left installed in the simulator from an earlier run kept executing stale test code even though xcodebuild recompiled the test bundle. Uninstall `com.chibitek.atomic.companion` and `com.chibitek.atomic.companion.uitests.xctrunner` from the simulator before a UI test run whose result matters.

## Not covered

- Apple Intelligence and downloaded models still have no web access; only Ollama cloud models gained browsing.
- Desktop-synced nicknames and the remaining shared chat module parity items are still open.
