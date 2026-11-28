<!-- spec-to-ship: spec -->
# Spec: Remote approval on the user's device

## Objective

Agent work on Erick's Mac stalls whenever macOS demands his fingerprint and he is not at the Mac (Erick, 2026-10-24). Approval requests must route to the user's device: when the session is remote, the request goes to his iPhone, where Face ID approves it, instead of waiting on a Mac dialog nobody can press.

## Non-goals (hard limits)

- Nothing here presses Apple's own fingerprint dialogs. Sudo Touch ID, Mac install prompts, and 1Password's local unlock live in the Mac's Secure Enclave and cannot be delegated. Those gates are removed by other means (Tier 1 below), never bypassed.
- Face ID on the iPhone authenticates Erick to the phone app. The phone's approval then authorizes Chibitek-agent actions over the paired secure channel. It is our authorization, not Apple's.

## Tier 1 (no new code, already started)

- 1Password service account: read-only token scoped to agent-readable vaults, loaded via `~/.config/atomic/op-loader.sh`. Kills the fingerprint prompt for secret reads. Token creation is Erick-only (1Password admin).
- App Store Connect key already file-based (`~/.appstoreconnect/asc.env`).
- Prefer direct-download installers over Mac App Store installs; agent flows never require sudo.

## Design

- New grant scope in `server/approval-grants.ts` for infrastructure actions (secret reads beyond the service account, pushes, deploys, installs), reusing `ApprovalGrantStore` once/always semantics and TTLs.
- Device routing: the server tracks which endpoint is live (desktop stream vs phone stream). Approval requests go to the live user device; a remote session (no live desktop stream) routes to the phone automatically. Never broadcast to all devices.
- Phone side: reuse the existing approval card path (already proven Mac-to-phone). Face ID gates the approve button.
- Grants are short-lived (minutes, not hours), single-purpose, and written to the audit log with device, time, and scope. Deny-by-default on expiry or disconnect.

## Tech stack

TypeScript server (node:http, vitest), SwiftUI iOS app (XcodeGen), LocalAuthentication on the phone.

## Commands

- `pnpm vitest run server/device-routing.test.ts`
- `pnpm typecheck` and `pnpm lint`
- `cd ios && xcodegen generate && xcodebuild -project Atomic.xcodeproj -scheme Atomic -destination 'generic/platform=iOS Simulator' build`

## Project structure

- `server/device-routing.ts`: liveness registry and route picker; `server/index.ts` wires it into the SSE route.
- `ios/App/BiometricApproval.swift`: the biometric gate; `ios/App/ChatView.swift` applies it to approval answers.

## Code style

Deterministic code, no runtime LLM calls. Grants and routing decide from stored data, never from message text.

## Testing strategy

Focused vitest unit tests for the route picker and registry; typecheck and lint gates; iOS verified by a full simulator build, biometric behavior verified on device by Erick.

## Boundaries

- **Always:** decide routing and grants from stored server data, run the focused tests plus typecheck before committing.
- **Ask first:** any change to what a grant may cover (the never-answer list in server/approval-grants.ts), any new device or notification channel.
- **Never:** press Apple's own prompts (sudo Touch ID, installer prompts, 1Password unlock), broadcast an approval to all devices, or put credential values in logs, frames or replies.

## Success criteria

- Routing picks the phone when the desktop stream is dead and the desktop when it is live; expired or disconnected grants deny.
- From a remote session, a bot's approval reaches the iPhone, Face ID gates the yes, and the Mac proceeds with no local prompt.

## Open questions

- Should a grant for an infrastructure action (pushes, deploys) be allowed to outlive the turn that asked for it, or is every infrastructure ask a fresh card? This increment ships routing and the phone gate only; grant scopes for infrastructure actions land in the next increment.
- APNs push to the phone when an approval routes there with no live desktop stream: which notification service do we already entitle?

## Verification

- `pnpm spec:check docs/specs/remote-approval/spec.md` and `.../plan.md`.
- Focused tests: routing picks the phone when the desktop stream is dead and the desktop when it is live; expired or disconnected grants deny.
- Manual: from a remote session, trigger a secret read, approve with Face ID on the iPhone, watch the Mac proceed with no local prompt.
