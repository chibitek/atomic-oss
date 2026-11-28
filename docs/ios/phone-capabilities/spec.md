<!-- spec-to-ship: spec -->
# Spec: Independent iPhone capabilities

## Objective

Implement public YouTube caption import directly on iPhone, and establish the concrete prerequisites for consumer subscription sign-in and MiniCPM-V 4.7. User request: October 20, 2026. No remote computer required for phone operations.

## Tech stack

SwiftUI, Foundation URLSession, existing CompanionCore package and XCTest. Existing local generation uses MLX Swift LM. No added dependency for captions.

## Commands

`swift test --package-path ios`; `xcodegen generate --spec ios/project.yml`; `pnpm copy:check`; simulator xcodebuild and PhoneWorkspaceUITests.

## Project structure

YouTubeTranscript.swift in CompanionCore owns parsing and bounded public networking. YouTubeTranscriptView.swift imports reviewed text through ChatView's existing draft and send flow. Research prerequisites are recorded in status.md.

## Code style

Port caption-track selection and JSON3 parsing from server/watch-along/youtube-public-transcript.ts. Use typed failures and the existing ephemeral-session pattern. No model call for extraction.

## Testing strategy

Validate allowed video URL shapes, reject foreign caption origins and redirects, exercise full fetch through isolated URLProtocol, and verify the unpaired phone UI can reach import and reject invalid links. Run the complete core suite and simulator app build. Live YouTube failures must remain failures, not fabricated summaries.

## Boundaries

- **Always:** bounded network responses, explicit user action, review before send, preserve existing draft, no private account access.
- **Ask first:** Git push and merge, external partner applications, release promotion beyond recurring authorized iOS TestFlight workflow.
- **Never:** copy browser cookies, reuse official clients' credentials or identity, claim captions include frames, advertise unverified MiniCPM as installed.

## Success criteria

Phone chat offers public caption import without pairing; valid captions enter the draft only after review; no request is sent to a model until the user sends the draft. Missing/blocked/oversized captions produce an actionable error. Subscription and MiniCPM prerequisites are documented accurately. Full audio/video extraction and native model runtime remain separate unfinished increments.

## Open questions

Atomic-specific ChatGPT private-client approval and xAI third-party registration are not verified. MiniCPM LES needs a pinned native build and physical-device memory/performance verification before a catalog entry can be offered.
