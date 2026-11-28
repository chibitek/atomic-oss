# Ready for you queue

Extends draft PR #316. The existing desktop attention panel and iPhone home entry list bot conversations across folders and linked repos. Waiting questions come first, then unreviewed successful responses, running work and older conversations. Hidden bots, internal incident/sweep threads and detached routine executions are excluded.

## Durable review

The server records the terminal successful message ID and completion time on the task. The review endpoint accepts only the exact current result ID, rejects stale IDs, and saves the reviewed ID in the existing task store. SSE updates paired clients. Opening an approval does not answer or dismiss it. New successful responses become ready again.

New finished-work check-in cards carry the same result ID. Open and Dismiss save its review state. Older cards and non-result cards preserve their original local dismissal behavior. Existing historical conversations remain browsable; only newly completed turns get the new successful-result marker. A finished turn is not independently verified deliverable completion.

The shared TypeScript selector in `shared/ready-queue.ts` can serve later project views and the macOS HUD. Those features are not implemented here. iOS applies the same ordering to the shared wire fields.

## Verification

- 51 focused tests: queue ordering, exact-result review, persistence, real-server stale-review rejection, check-in eligibility, quiet hours, deduplication and existing attention behavior.
- Desktop renderer interaction test on macOS: check-in controls, queue navigation and minimum 44-pixel row height.
- Swift core suite: 634 executed, 1 skipped, 0 failures.
- iPhone Duo simulator, iOS 27.1: queue opens the selected conversation at default text size, minimum 44-point row height. Existing same-bot and cross-bot check-in navigation rerun.
- Production web build and TypeScript compilation; lint/copy/spec checks.

Screenshots are test fixtures, not installed production data. They are saved under the requested workspace destination and linked in the PR update. No merge, release or TestFlight upload.

The full repository suite was not rerun. The pre-existing draft PR #316 broad-suite failures and unclassified digest startup timeout remain outside this queue change; this document does not claim full-suite green.
