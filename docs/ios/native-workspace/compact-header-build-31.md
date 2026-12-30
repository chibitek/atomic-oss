# iOS compact header, build 31

Date: 2026-10-18. Follow-up to the phone workspace screenshots.

The thread and model controls used to float over the conversation. Only the
back-button row reserved space. Opening the keyboard made the overlap especially
visible. The complete header now reserves its own space, with thread and model
controls sharing one row. Removed the 72-point transcript spacer and reduced
horizontal transcript margins from 16 to 8 points. The same layout serves phone
and remote workspaces. The remote bot profile button remains over its avatar.

## Verification

- CompanionCore: 620 tests passed, zero failures.
- New UI regression checks thread and model controls stay above a reply with
  the keyboard open and occupy the same row.
- Copy gate: passed, strict mode.
- Changed-code secret scan: no findings. Full tracked-source scan includes
  existing translation strings, test credentials, vendor examples and public
  OAuth client identifiers; these are outside this layout change.
- Broad UI run: 13 of 16 passed. The table-height failure reproduced identically
  with the original main layout and is tracked as Mochii c4fa9459-b236-4ffd-b5c1-c0aabc62495b.
- Search and draft checks passed on focused reruns without changing their assertions.
  A separate rerun was interrupted while an older test runner was being stopped.
- Phone keyboard screenshot inspected: header controls share one row, messages
  remain below them, bubbles use the wider transcript margins.
- Signed archive and upload succeeded. Apple verification at 2026-10-18T08:44:01Z:
  build 31 VALID, IN_BETA_TESTING, Chibitek Internal membership verified.
- Remote screenshot inspected after the successful draft-isolation rerun.
- Pre-push lint, typecheck and locale checks passed.
- Evidence lives in `.verification/` in the compact-header worktree; final focused
  results: `Test-Atomic-2026.10.18_04-36-18--0400.xcresult` and
  `Test-Atomic-2026.10.18_04-38-39--0400.xcresult`.

## Review and rollback

The change is confined to layout, a UI regression and the build number. No
provider, persistence, account or network behavior changes. Correctness is checked
through screen geometry and existing thread workflows; the layout uses existing
SwiftUI primitives, has no new dependency and adds no per-message work.
If header controls become inaccessible or cover messages on a physical device,
revert the layout commit through a PR and ship the next TestFlight build.

## Merge policy

PAW (Personal Artificial Workflows) rule 10 was reaffirmed with a dated backup: never require a green GitHub
Actions status before merge. Use verified checks on our machines. The existing
PAW handoff and Atomic handoff already carried this rule.
