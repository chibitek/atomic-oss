<!-- spec-to-ship: plan -->
# Plan: Independent iPhone capabilities

## Goal

Deliver a tested phone-native public caption import and resolve native subscription/model integration prerequisites.

## Source spec

[spec.md](spec.md)

## Dependency graph

Existing public transcript parsing -> Swift transport/parser -> review sheet -> chat draft -> core and simulator checks. Provider and MiniCPM research are independent.

## Tasks

### Task 1: Implement bounded public captions and the review-to-draft UI.
   Acceptance: phone users can request public captions without pairing or credentials; failures are explicit.
   Verify: YouTubeTranscriptTests, PhoneWorkspaceUITests and simulator build.
### Task 2: Record current provider and MiniCPM requirements with primary sources.
   Acceptance: no unsupported sign-in or model availability claims.
   Verify: inspect official docs, source tree/revision, actual weight sizes and current Atomic runtime.

## Checkpoints

Review complete diff, run core suite, copy and document gates. No push or merge without Erick's request. No signed distribution candidate until the release scope and UI checks are ready.

## Risks

YouTube's public caption endpoints may be blocked or change. Captions do not represent visual content and can contain adversarial instructions. A 3 GB inference claim is not a 3 GB model download. Provider CLI OAuth is not proof of third-party native-app eligibility.
