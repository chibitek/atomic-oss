<!-- spec-to-ship: ship -->
# GO/NO-GO: chat continuity, internal build 27

## Change summary

Persist the current standalone Ollama conversation, draft and model on iPhone.
Internal TestFlight only. No Git push, merge or App Store review submission.

## Review findings

No open Critical or Required findings. Owner review covers all five axes in
review.md. A multi-conversation library and live personal-account sending are
separate follow-up scope, not claimed by this stage.

## Checklist

- [x] Scope implements Erick's authorized next feature batch.
- [x] Full core suite passed: 601 tests, zero failures.
- [x] Full LocalChatUITests passed on the final sources: 12 tests, zero failures.
- [x] Simulator compilation and signed release archive succeeded; strict deep signature verification passed.
- [x] Copy gate, spec/plan checks and diff whitespace check passed.
- [x] Account/history boundaries and failure paths reviewed; credential storage is unchanged.
- [x] No actual account keys or tokens are in the diff or retained verification output.
- [x] Staged delivery is restricted to the already-authorized internal TestFlight workflow.
- [x] Rollback availability checked through Apple's API: build 26 is VALID, not expired, in Chibitek Internal testing.

## Rollback plan

- Trigger: cloud history is lost, account isolation fails, or build 27 cannot open chat on a physical device.
- Steps: return internal testers to previous build 26 in TestFlight; preserve the build 27 history file for recovery. Prepare a corrective branch and signed internal build before retrying. No server or database migration is involved. Build 26 does not read the new history file; it temporarily hides the saved conversation rather than deleting it.
- Owner: Atomic Engineering. Availability was checked; no tester's installation was changed as a rollback exercise.

## First-hour checks

- [x] Archive version 27 and strict signature are verified.
- [x] Simulated relaunch, saved draft, clearing history and damaged-file protection pass.
- [x] Apple processing and explicit internal group availability verified at 20:56:07 UTC: VALID and IN_BETA_TESTING, Chibitek Internal.
- [ ] Physical-device acceptance with the person's actual Ollama account is verified.

This client-only batch has no deployed server health endpoint or new server
latency metric. No production performance or live-account acceptance is inferred
from simulator results. Atomic Engineering owns upload/processing verification;
the existing Ollama bug stays open for personal-account acceptance.

## Decision

GO for internal TestFlight, Atomic Engineering, October 16, 2026. Broader platform
parity and public distribution are not certified by this decision.
