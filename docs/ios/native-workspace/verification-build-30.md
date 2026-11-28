# iOS build 30 verification (phone workspace fixes)

Date: 2026-10-17. Branch `Dev_Erick-ios-workspace-fixes`, worktree `/Users/erick/repos/atomic-ios-native-workspace`. Mochii task f2f5953e-6b4a-4037-a789-b8c11713b0b3 (Atomic project).

## What changed since build 29

Erick's screenshot of build 29 showed four defects in the "This iPhone" workspace. Each is fixed at its root:

- "N of M" switcher under every user message: `PhoneWorkspace.state` gave transcript messages no `parentId`, so the shared store treated all user messages in a thread as alternates. Messages are now one linear chain. Test `testTranscriptIsOneChainSoUserMessagesAreNotAlternates`.
- Chibi's face drawn over the header pills: the face overlay in `ChatView` measured from the screen top while the view starts under the workspace picker. It now offsets by its own position in the window. Confirmed by simulator screenshot (`build30-chat.png`).
- Pasted link used verbatim as the thread title: `PhoneWorkspace.title(for:)` keeps the first line and reduces links to their host. Test `testThreadTitleUsesTheFirstLineWithLinksReducedToTheirHost`.
- Messages left without a reply: cloud replies were one unstreamed request with no background hold, so a swipe home suspended the app mid-answer, and a redundant post-reply Keychain re-read could drop a finished reply silently. Replies now stream line by line into the live bubble, the turn holds a `UIApplication` background task, partial text is kept if the request fails, the resource timeout is 600 s, and the silent drop is gone. Test `testStreamedLinesAreJoinedAndReportedAsTheyArrive`.
- `ChibiAvatarAnimationUITests` still expected the remote-first home screen from before build 29; it now switches to the preview computer like the other remote suites.
- `server/config.ts`: the intentional control-character regex carries the same lint directive the rest of the server uses, so pre-push lint passes again.

## Evidence

| Check | Result |
| --- | --- |
| `swift test` (CompanionCore) | 620 tests, 0 failures |
| UI suites PhoneWorkspace, LocalChat, ChibiAvatarAnimation, ActivityVisibility, ComposerReturn | 20 tests passed (`.verification/uitests-30.xcresult`, `.verification/uitests-30b.xcresult`) |
| Header layout | face in the header row between back and options, pills clear (`native-workspace-evidence/build30-chat.png`) |
| Archive | `** ARCHIVE SUCCEEDED **` (`native-workspace-evidence/archive-30.log`) |
| Upload | `Upload succeeded`, `** EXPORT SUCCEEDED **` (`native-workspace-evidence/export-30.log`) |
| TestFlight | build 4a6b788a-245e-41d3-89b0-67aec9ca7a91, version 30, processingState VALID, IN_BETA_TESTING, Chibitek Internal membership verified (`native-workspace-evidence/verify-testflight-30.json`) |

## Not covered

- Apple Intelligence and downloaded models still have no web access.
- Desktop composer typing lag is a separate open item.
- Device-side confirmation of the background hold (swipe home mid-reply) is for Erick on the TestFlight build.
