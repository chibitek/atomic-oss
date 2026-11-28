<!-- spec-to-ship: review -->
# Review: shared native iPhone workspace

## Summary

Owner review of PhoneWorkspace persistence/projection, Session runtime routing, shared view activation, account form reuse, workspace naming and the focused regression tests. Peer requests were interrupted; no independent review is claimed.

## Correctness

Core tests cover account boundaries, immutable execution scope, migration idempotency, corrupt-store preservation, thread/folder mutations and empty-folder search. UI evidence covers the shared composer, thread creation, draft relaunch, model and account navigation, first-use flow and remote activity/Return behavior. Final cancellation and folder UI checks remain the release gate. Unavailable phone actions do not pretend to execute remote operations.

## Readability

Existing Session entry points contain short local branches, with local storage/execution grouped together. ChatView's large SwiftUI expression is split into layout, navigation and lifecycle pieces to permit type checking. No parallel production chat implementation is introduced.

## Architecture

PhoneWorkspace projects into existing CompanionState/Bot/BotTask/Message values; the existing ChatListView, ChatView and TaskManagerView render them. The source nickname remains distinct from machine identity and phone-only overrides. Existing provider clients and Keychain reads are reused. Language-model calls produce conversational answers; deterministic code cannot produce those answers. Routing, persistence, policy and controls are code.

## Security

Cloud requests contain only the captured account-scoped thread. Switching execution scope creates a fresh thread. Completion checks workspace generation, turn identity and the current account key digest. No credentials enter transcripts or logs. Legacy sources remain on disk, unreadable stores are not replaced, and test launches use isolated fixture paths. No auth/token writer or provider endpoint was changed.

## Performance

Saved drafts use the existing atomic local persistence approach. Writes run on the main actor and rewrite the workspace file; this is a known scaling limit for a large thread library, not proof of latency under a large workload. No additional runtime model calls are used for labels, routing or search. Provider model discovery occurs on activation/refresh, not each render.

## Findings

- Required (resolved): separate phone rendering violated the request; production routes now use the actual shared screens.
- Required (resolved): stale replies and cleanup need captured thread/workspace/account/turn identities; adapter guards both success and failure paths.
- Required (resolved): empty folders were omitted from management; grouping now explicitly supports them and has a regression test.
- Required (resolved): built-in Chibi without remote avatar metadata fell back to a generic mascot; shared avatar renderer now uses the bundled identity image.
- FYI: native tools, attachments, profile editing, reactions, branching edits and additional subscriptions remain outside this increment. Physical-device/live-account acceptance is separate from simulator proof.
- Required: finish final UI checks and verify the signed archive before internal release.

## Verdict

REQUEST CHANGES until the final UI and archive gates are complete.
