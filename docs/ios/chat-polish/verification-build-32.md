# Chat layout and code disclosure, build 32

Erick's October 18 screenshots show stacked workspace, avatar, thread and model rows consuming conversation space. This change uses the existing shared chat module for phone and remote workspaces.

- Avatar and thread selector share the navigation row; remote bot settings remain in Thread options.
- Workspace selector uses a compact text menu. Model controls move beside the composer.
- Default developer prompt chips are hidden; saved custom quick replies remain available when not typing.
- Fenced code starts collapsed in a Code disclosure. Text remains selectable after expansion. Background activity keeps its existing hidden default and Settings control. Approvals and errors are unchanged.

## Verification

- 620 CompanionCore tests passed.
- Five PhoneWorkspace UI tests passed, including code expansion/collapse, header geometry with keyboard, thread/draft persistence, account settings, folders and cancellation isolation.
- Final-build reruns passed code disclosure, header geometry, and remote activity visibility. Composer Return test passed after explicitly waiting for keyboard focus.
- Simulator build, signed build 32 archive and strict signature verification passed. Copy check passed.
- Screenshots inspected in .verification/screenshots; simulator is isolated Atomic-Chat-Polish. No user account or paired computer was used.
- TestFlight verified at 2026-10-18T21:09:39Z: build 32 VALID, IN_BETA_TESTING, Chibitek Internal membership confirmed. Apple build ID: 194a4c46-cec1-460f-8b89-c1f749383c84.

## Review and rollback

No provider, authentication or persistence logic changed. SwiftUI disclosure preserves code rather than deleting it. Header actions retain accessibility identifiers. If controls become inaccessible, revert this layout through a branch and release the next TestFlight build.
