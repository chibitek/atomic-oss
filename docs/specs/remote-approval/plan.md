<!-- spec-to-ship: plan -->
# Plan: Remote approval on the user's device

## Goal

Route approval requests to the user's live device (phone when away from the
Mac) and gate the phone's yes with Face ID, so agent work no longer stalls
on a Mac prompt nobody can press.

## Source spec

[docs/specs/remote-approval/spec.md](spec.md), agreed with Erick 2026-10-24.

## Dependency graph

Task 1 (server routing) and Task 2 (iOS gate) are independent increments of
the spec and ship together here.

## Tasks

### Task 1: Approval device routing (server)

Verify: `pnpm vitest run server/device-routing.test.ts` passes and `pnpm typecheck` is clean.

Acceptance criteria: routing picks the phone when the desktop stream is dead, the desktop when it is live, and reports not-live when nothing is connected.

`server/device-routing.ts`: `DeviceRouteRegistry` counts live user streams
by device kind (loopback is the desktop, a paired session is a phone) and
`pickApprovalRoute` answers where an approval goes: the desktop whenever it
is live, the phone when it is not, the phone with `live: false` when nothing
is connected (the ask waits; deny-by-default). `removeStream` owns every
stream-removal path (close, audience change, session revocation,
backpressure) so the counts cannot drift from the stream set. The stream's
hello frame carries `approvalTarget` so clients learn the route without a
new endpoint.

### Task 2: Face ID gate on approval answers (iOS)

Verify: `cd ios && xcodegen generate` and a Debug simulator build succeed; Erick confirms the prompt on device.

Acceptance criteria: approving a card on the phone asks for Face ID or the passcode; denying never asks; a cancelled prompt sends nothing.

`ios/App/BiometricApproval.swift` evaluates `.deviceOwnerAuthentication`
(Face ID with passcode fallback). In `ios/App/ChatView.swift`, every
non-refusal answer on a pending approval card and the "Always allow this
tool" button authorize first; refusals never ask. Devices with no
biometrics and no passcode behave as before. `NSFaceIDUsageDescription`
added to `ios/App/Info.plist`.

### Deferred (next increments)

Verify: nothing to verify; this list is scope for later increments, not work shipped here.

Acceptance criteria: no deferred item ships in this increment.

- Grant scopes for infrastructure actions in `server/approval-grants.ts`
  (secret reads beyond the service account, pushes, deploys, installs), with
  short TTLs and audit rows naming device, time and scope.
- 1Password service account (Tier 1): token creation is Erick-only; the loader
  at `~/.config/atomic/op-loader.sh` already prefers it.
- Push notification to the phone when an approval routes there with no live
  desktop stream.

## Risks

- Routing counts could drift from the real stream set if a removal path is missed; every path now goes through `removeSseClient`, and the registry clamps at zero.
- Face ID gate could annoy on rapid multi-card turns; each card's yes is a separate proof by design, refusals stay ungated, and devices without biometrics or a passcode behave as before.
- The hello frame exposes which device kind is live; it reveals presence, not identity, and goes only to already-authenticated streams.

## Checkpoints

- `pnpm vitest run server/device-routing.test.ts`: routing picks the phone
  when the desktop stream is dead and the desktop when it is live; counts
  never go negative; non-user streams are ignored.
- `pnpm typecheck` clean; `pnpm spec:check docs/specs/remote-approval/spec.md`
  and this plan pass.
- iOS: `xcodegen generate` plus a Debug simulator build succeeds.
- Manual (Erick): from a remote session, trigger a secret read, approve with
  Face ID on the iPhone, watch the Mac proceed with no local prompt.
