# Standalone subscription chat

Status: build 25 uploaded, processed and IN_BETA_TESTING.
Root worktree: atomic-platform-update-20261015.

## Scope and acceptance

Erick requested independent iOS subscription access alongside local models and
approved the provider credential work on October 16, 2026. This increment adds
Ollama account access without pairing. The wider goal still includes more
supported providers and independent tools. This increment does not implement
those remaining capabilities or claim every consumer subscription is supported.

Ollama documents direct HTTPS access with an account key, no desktop install:
https://docs.ollama.com/cloud
https://docs.ollama.com/api/authentication

Current billing uses account credits, including monthly plan credits, then
purchased credits. The UI says this explicitly; it is not unlimited usage:
https://ollama.com/pricing

## Implementation

- Unpaired home and Settings expose Subscription chat; local models remain separate.
- A dedicated screen owns cloud history only in memory and clears it on exit or
  account removal. It never reads LocalChatStore or paired desktop history.
- Keys use the existing device-only Keychain storage with a separate account ID.
  Saving validates syntax only, not account entitlement. An actual request reports
  provider rejection; the UI says saved, not authenticated.
- Fixed HTTPS origin, no redirects, ephemeral session, no cookies or credential
  cache, bounded request/response sizes and 120-second timeout. No automatic retry,
  model substitution or provider fallback. Provider error bodies are not displayed.
- Model names come from the provider's public model list. Availability depends on
  the account. Cancellation invalidates the turn before cancelling its request.
- Existing local inference and local logs remain on-device.

Runtime model call reason: generating an answer to arbitrary user questions
requires inference; routing, credential handling and validation are plain code.

## Verification and remaining work

- Core suite: 598 tests passed on October 16, including six new transport/input/
  redirect/cancellation/history tests using an isolated URLProtocol transport.
- Copy gate passes; source-level warnings count Swift negation operators as
  exclamation marks. No new public copy uses exclamation marks.
- Final isolated LocalChatUITests run passed all nine tests, including unpaired
  subscription entry, local-history exclusion and paired local chat. Earlier
  runs exposed duplicate local-chat navigation and an intermittent composer
  focus failure. The canonical local-chat link now lives at the top of Settings;
  the paired test waits for an enabled, hittable composer and the keyboard.
  Log: /tmp/atomic-subscription-ui-final.log. Result bundle:
  .verification/ios-subscription/Logs/Test/Test-Atomic-2026.10.16_09-25-03--0400.xcresult.
- Xcode 27.1 needed its Metal toolchain restored. First app build failed there;
  subsequent command removed an explicit simulator SDK override that incorrectly
  applied to a host macro target. Full simulator app build now passes.
- Live authenticated provider reply and secure-key UI flow remain unverified. No subscription credentials were read
  from the user's other applications and no live inference was charged.

## Review and rollback

Review correctness, clarity, architecture, security and performance before merge.
Do not ship on core tests alone: app compile and isolated UI checks must pass,
followed by signed upload and verification of the internal TestFlight group.
If account routing or history isolation fails, do not publish this candidate.
Revert this feature commit through a PR; existing local chat and paired access
remain independently implemented. Never delete unrelated pairing credentials.

## Root review, October 16

The teammate reviews were interrupted and produced no findings. Root read the
seven-file candidate and Keychain/local-log callers directly. Fixed oversized
requests entering cloud history before validation: preparation now succeeds
before the message is appended or the draft is cleared. New conversation lets
users recover when existing context reaches the size limit. Cancellation now
has an in-flight URLProtocol check that asserts the transport stops, rather
than checking cancellation only before the client starts. The revised core
suite passed all 598 tests. Copy checks pass; Swift punctuation causes warnings
when source is scanned as prose. Updated privacy, setup and release copy to
explain the separate cloud path and device Keychain retention.

Full feature acceptance remains pending live provider verification. Internal beta
delivery is for testing this bounded increment. The revised UI suite passes all nine tests. Readability and architecture use the existing
log and Keychain patterns with no added dependency. Security review found fixed
HTTPS routing, refused redirects, transient cloud history and no key logging;
the Keychain group is shared with trusted Atomic extensions. Requests and
responses are size/time bounded. No independent reviewer approval is claimed.

Build 25 signed archive succeeded with automatic provisioning. The archived
app passed `codesign --verify --deep --strict`; its bundle version is 25.
Archive: .verification/Atomic-subscription-25.xcarchive.
Evidence: .verification/ios-subscription-evidence/ (including binary SHA256).

The interactive Xcode account export failed, including after account restoration.
Using the existing App Store Connect API credentials resolved upload. Export
succeeded at 10:10:49 EDT on October 16. Apple reports build 25 as VALID,
not expired, with no non-exempt encryption. Build ID:
dc43de01-186f-46c0-9005-8ce57d5bed3d. Apple subsequently reports internalBuildState IN_BETA_TESTING with automatic
notifications enabled. Chibitek Internal has access to all builds. An explicit
assignment attempt timed out; its individual outcome is unknown. Subsequent use
of the documented build query with included betaGroups returned HTTP 200 and
explicitly listed Chibitek Internal in build 25's relationship. Group membership
is now verified. The earlier group-side empty list and unsupported related-group
read were insufficient evidence of missing access. Device installation remains
unverified. The reusable checker is scripts/verify-testflight.mjs, with focused
regressions covering membership, readiness and retry classification. Evidence directory: `.verification/ios-subscription-evidence/`.
Upload: `atomic-subscription-upload-api.log`.
Processing: `testflight-query.log`.
Internal testing: `testflight-availability.json`.
Explicit group membership: `curl-probe.log` and `curl-probe-recheck.log`.
The reusable checker exited 0 at 14:35:16 UTC, confirming the intended bundle,
VALID processing, IN_BETA_TESTING and explicit Chibitek Internal membership.
Combined result: `testflight-verified.json`. No Git push or merge was performed.
Source: a0e73a72; later commits only update release documentation.
