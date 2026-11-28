# Native iPhone workspace verification

October 16, 2026. Work in progress, not a release receipt.

## Implementation

Production phone selection now opens the existing ChatListView, ChatView and TaskManagerView. Session projects the persisted PhoneWorkspace into the same state types and branches its send, stop, thread, search, draft and export operations according to the selected workspace. No second production phone chat renderer remains. The previous standalone views remain behind an explicit DEBUG preview flag for their regression tests; account setup reuses the existing credential form.

Local execution uses the existing Apple Intelligence, downloaded model and fixed-endpoint Ollama clients. A thread's account scope is immutable. Changing between on-device and cloud execution creates a new thread without transferring history. In-flight replies capture thread, account, workspace generation and turn identity. Stopping or switching rejects stale replies and stale cleanup. User messages are persisted before a request starts. Failed saves retain the draft. Legacy files are imported once and retained; unreadable sources and workspace stores are not replaced.

The shared model menu lists actual available providers rather than inventing subscriptions or model classes. Attachments, computer viewing, remote profile editing, reactions and branching edits are not implemented locally; unavailable actions are disabled or omitted. Thread creation, naming, pinning, archiving, deletion, folders, search, drafts and transcript sharing execute locally.

## Verified so far

- Full CompanionCore suite: 608 tests passed, zero failures, /tmp/atomic-native-final-core.log.
- Copy gate: passed, /tmp/atomic-native-copy.log.
- Simulator build and three UI tests passed in .verification/native-workspace-ui-5.xcresult: remote activity visibility, remote keyboard Return, and phone shared chat/thread/model/draft continuity.
- Inspected screenshots exported to .verification/native-workspace-shots: phone model menu, phone thread picker, remote activity hidden and shown. Shared header/composer/thread rendering is visible; activity receipt wraps without the former oval background.
- Follow-up corrections from inspection: compact plus menu for thread/folder creation, explicit unsupported-capability states, account form navigation and strict legacy import. Final regression run is pending.

No live provider account call, physical-device acceptance, independent peer review, signed archive or new TestFlight availability is claimed here. All peer implementation requests were interrupted. Source naming changes remain local and require a future desktop release before paired phones can receive newly edited source nicknames.
