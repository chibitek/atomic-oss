<!-- spec-to-ship: plan -->
# Plan: standalone chat continuity

## Goal

Persist the phone cloud conversation safely and document the next parity gaps.

## Source spec

[Chat continuity spec](spec.md), based on Erick's next-batch request.

## Dependency graph

Storage tests and implementation precede view integration. Integration precedes
UI checks, review and signed internal delivery. The parity baseline is independent.

## Tasks

### Task 1: persist cloud-only state

- Files: SubscriptionHistory.swift, SubscriptionHistoryTests.swift.
- Acceptance: round-trip state, key isolation, explicit read errors, protected atomic writes.
- Verify: `swift test --package-path ios`.

### Task 2: restore and save the primary chat

- Files: SubscriptionChatView.swift, OnboardingViews.swift, LocalChatUITests.swift.
- Acceptance: relaunch restores the draft and conversation; cleared chat stays cleared; unreadable files block sending; no duplicate history owner.
- Verify: full LocalChatUITests on the isolated simulator, simulator build, copy check.

### Task 3: record parity and verify delivery

- Files: parity baseline, release version, verification record.
- Acceptance: platform claims distinguish source support from runtime evidence; signed internal build processes and is available to Chibitek Internal.
- Verify: signature verification and scripts/verify-testflight.mjs output.

## Checkpoints

No push or merge. Review source and test evidence before the authorized internal
TestFlight upload. Live personal Ollama account acceptance remains open.

## Risks

Key rotation starts an empty conversation intentionally. History is local to
this iPhone, not a synchronization feature. Damaged history is preserved and
requires recovery rather than silent reset. The draft and current conversation
share one atomic file, suitable for the existing bounded text-chat client.
