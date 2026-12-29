# Atomic live computer control v1 (draft)

## Evidence boundary

Correction, 2026-12-15: the local ChatGPT 26.1117.41037 (29803) bundle
contains `Contents/Resources/cua_node/lib/node_modules/@oai/sky`. The earlier
ASAR-only keyword search missed this companion tree. No copy from another Mac
is required. The earlier seven ASAR integrity contradictions remain a separate
limitation; they do not establish absence of computer-use code.

REA parsed all 262 JavaScript sources in the sky tree with zero parse failures.
Static graph coverage remains partial, with 17,847 semantic unknowns. Evidence:
`ev_d50dc87ee2feef227f06450dd300b5ff6de2d1cce4d243949ed2e5ef6fafca57`.
Native helper inventory confirms SkyComputerUseService, SkyComputerUseClient,
CUALockScreenGuardian and an installer. Native client strings explicitly name
SkydiveSessionUsage, SkydiveServerInterruptReceived and SkydiveEngineConnectionRetried.
These are shipped strings, not proof of runtime reachability or account access.

The JavaScript macOS adapter exposes app state, click, drag, keys, scrolling,
text entry and selection. Audio methods are conditional on SKY_ENABLE_AUDIO.
Its policy wrapper requests app-scoped session/persistent approval, separate
session-only audio approval, and distinguishes user stop/intervention from failure.
The native pipe serializes requests, carries deadlines and API versions, limits
message frames, and rejects pending calls when the connection closes.
Source boundaries: targets/mac/create_client.js, computer-use-policy.js,
native-pipe.js, get_app_state.js and errors.js within the shipped sky package.
No vendor source or assets are copied into Atomic.

Native decompilation remains blocked: the connected REA provider requires
Ghidra 12.2 or newer; the configured installation is 12.1.4. No other native
provider is configured and no additional software was installed. Native strings
were inventoried separately; this is not a substitute for decompilation.
No live Skydive session, continuous capture rate, overlay behavior or native
cancellation behavior has been verified. Do not claim a full clone from this evidence.

The [official announcement](https://openai.com/index/meet-skydive/) dated
2026-12-14 documents voice/text operation, continuous screen input, annotations,
and interruption. Those are vendor claims, not measurements of our implementation.
Atomic will implement original code and styling, not copy ChatGPT assets or code.

## V1 design

1. Entry: reuse the Computer panel and selected conversation. Later add an
   explicit live-session entry and desktop shortcut. Starting does not silently
   change the selected computer or enable microphone/screen permissions.
2. Permissions: reuse Atomic's native permission broker and configured provider.
   Show target and capture state. Request microphone access only for voice.
   Preserve scoped action approvals, human takeover, and revocation behavior.
3. Control: reuse the computer driver and server hold. Capture fresh observations
   after actions. Before continuous streaming, verify an available supported
   audio/video model transport, its retention terms, costs and cancellation API.
   Do not promise Skydive latency or use undocumented ChatGPT endpoints.
4. Overlay: original Atomic floating status with target, current action, capture
   indicators and Stop. Add bounded annotation shapes, noninteractive by default;
   do not change focus or intercept clicks except on explicit controls.
5. Interrupt: expose existing Take control / Hand control back on This computer.
   A hold refuses later proxy calls; it does not cancel an already-dispatched
   OS action. Static target evidence reinforces a later milestone for native in-flight cancellation and a
   desktop-wide stop shortcut, with stale-action rejection after resume.
6. Guidance: reuse queued steering; verify route availability and delivery before
   claiming a direction change. Voice partials may update a draft, but must not
   independently authorize a consequential action.

## First increment

ComputerPanel previously rendered takeover and held/help states only for remote
or VM surfaces. Expose those existing controls for the local phase too, without
opening a VM viewer or requiring a VM URL. No new permission or token mechanism.

Regression: the real local MCP proxy, under Node and Electron, observes the
production ComputerControl hold, refuses calls, permits calls after explicit
release, and refuses again after a second takeover. Refused actions must not
replay later. Existing call counters verify only permitted calls reach the driver.

## Acceptance and limits

- Automated: control ordering, local proxy take/release/re-take, no replay,
  offline control endpoint refusal, typecheck, lint, build, locale validation.
- Still required: rendered local-panel click test, installed macOS acceptance,
  native behavior analysis and real provider latency measurement.
- Not implemented here: continuous video/audio, annotations, global interrupt,
  dock entry, native cancellation or cross-platform parity.
- No merge, production release or installation without confirmation.
