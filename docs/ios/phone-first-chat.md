# Phone-first Chibi chat

Requested by Erick on October 16, 2026. Atomic on iPhone is the primary
experience; other Atomic workspaces are optional destinations.

## Acceptance

- First use presents a full-screen animated, interactive setup wizard.
- Every normal launch starts on this iPhone, even when paired.
- Saved workspaces have one-tap buttons and a direct return to this iPhone.
- On-device and Ollama conversations stay separate from connected workspaces.
- Ollama account setup opens separately from the full-size conversation.
- Loading models selects an available model; a valid explicit choice survives.
- Missing keys, unavailable models and request failures remain visible.
- Reduce Motion disables the Chibi mark animation.

## Implementation

RootView owns the phone conversation for the app session. The existing connected
workspace view retains pairing, notification onboarding, approvals and remote
chats. Account storage and fixed HTTPS provider routing are unchanged.

The disabled Send report exposed an empty model selection after a successful
model-list load. The default-selection regression checks cover first use,
retained choice, removed model and empty list. Actual account acceptance is not
inferred from that test or from a successfully saved key.

## Remaining limits

Standalone Ollama is still text chat without tools or connected apps. Build 26 keeps cloud
history in memory across workspace switches. Build 27 persists
the current conversation and draft on this iPhone and is available to Chibitek
Internal testers; see chat-continuity/verification.md.
Live account sending and physical-device workspace switching require beta
acceptance before this task can be closed.

## Build 26 verification

Source: `a813ba69` on `Dev_Erick-ios-phone-first`.

- Core suite: 599 tests passed.
- LocalChatUITests: 10 tests passed on an isolated iPhone 17 Pro simulator.
- Simulator build and signed device archive succeeded.
- Archived app version: 26. Strict deep signature verification passed.
- Binary SHA256: `6afc94f05ee7dab81e49c186330677a8837b83684aa7aed5d1a87abe7423f31c`.
- Upload succeeded at 13:35:41 EDT on October 16, 2026.
- Apple verification at 17:43:39 UTC: VALID, IN_BETA_TESTING, explicit Chibitek Internal membership.
- Apple build ID: `67e64bfc-6269-4567-98b0-f5da38d3a09e`.

Evidence: `.verification/phone-first-evidence/` and
`.verification/Atomic-phone-first-26.xcarchive`. No Git push or merge.
