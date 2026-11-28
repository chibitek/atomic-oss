<!-- spec-to-ship: ship -->
# GO/NO-GO: shared iOS chat, internal build 28

## Change summary

Shared standalone chat rendering and composer styling, quiet activity defaults, persistent Settings toggle and rectangular activity receipts. Internal TestFlight only.

## Review findings

No open Critical or Required findings in the owner review. No independent teammate review is claimed. Local chat remains distinct from cloud history and provider capabilities remain explicit.

## Checklist

- [x] Implements Erick's requested UI correction.
- [x] Full core suite passed: 604 tests.
- [x] All 15 selected UI checks passed: 13 LocalChatUITests, one ComposerReturnUITests and one ActivityVisibilityUITests.
- [x] Signed build 28 archive and strict deep signature verification passed.
- [x] Standalone cloud, local, remote activity-on and activity-off screenshots inspected.
- [x] Copy and whitespace checks passed; five-axis owner review complete.
- [x] Credential storage, provider routing and saved-history boundaries remain unchanged.
- [x] Internal delivery is covered by standing authorization.
- [x] Previous build 27 verified VALID and available to Chibitek Internal for rollback.

## Rollback plan

- Trigger: navigation or sending breaks on physical devices, or activity preference hides an actionable card.
- Steps: return internal testers to build 27 using TestFlight, retain conversation files, and prepare a corrective branch/build. No server or database migration exists. No tester installation was changed as a rollback exercise.
- Owner: Atomic Engineering.

## First-hour checks

- [x] Archive identity and signature verified.
- [x] Simulator chat, persistence, cancellation and navigation checks passed.
- [x] Apple processing and internal group availability verified at 21:49:22 UTC: VALID, IN_BETA_TESTING, Chibitek Internal.
- [ ] Physical-device and live-account acceptance verified.

Distribution evidence is recorded separately in verification.md after upload. Physical-device acceptance is not inferred from simulator tests. This client-only change has no deployed server health endpoint.

## Decision

GO for internal TestFlight, Atomic Engineering, October 16, 2026. No Git push, merge, public release or App Store review submission.
