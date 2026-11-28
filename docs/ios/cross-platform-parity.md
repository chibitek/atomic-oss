# Atomic feature parity baseline

Erick's direction, October 16, 2026: iOS, Windows and eventual Linux should reach
macOS feature parity. The same capability can use the native UI and permissions
of each platform. Platform restrictions must be explained, not bypassed.

This is a source-based planning baseline, not a certification of installed
Windows or Linux builds. Desktop refs checked: origin/main 68083cbb and
origin/Dev_Erick 7b1caa31. iOS baseline: internally available build 26, fdc5a45b.

| Capability | iOS | Windows | Linux | Next verification |
| --- | --- | --- | --- | --- |
| Independent chat and setup | Phone-first chat, wizard and workspace switching in build 26 | Shared desktop app exists | Shared desktop source exists; release readiness unverified | iPhone personal-account send; Windows clean install |
| Conversation continuity | Current batch saves cloud chat and draft; on-device history already persists | Shared desktop history | Shared desktop history source | Isolated relaunch tests; installed desktop checks |
| Models and subscriptions | Ollama direct account chat; Apple Intelligence and downloaded models; other provider subscriptions incomplete | Shared provider engines; native installation still matters | Shared provider engines; native installation still matters | Each supported provider on its target platform |
| Bots, teams, tasks, approvals | Connected-workspace views exist; standalone execution incomplete | Shared desktop surface | Shared desktop surface | Verify each user flow, not just matching menus |
| Marketplace and MCP tools | Independent tool execution and account setup remain unfinished | Shared desktop server routes | Shared desktop server routes | Official connector sign-in and approved read/write flow |
| Routines and organization skills | Standalone parity incomplete | Shared desktop implementation; private skill delivery has a separate unfinished Stiki connection | Same source, future packaging checks | Entitlement and organization isolation before availability claims |
| Dictation and voice | Native mobile input and voice need a dedicated parity pass | Windows dictation implementation and tests exist in electron/dictation-win.mjs | No equivalent engine proven here | Real microphone, completed phrases, Stop and transcript retention |
| Computer control and screen preview | Connected authorized surfaces; iOS platform limits apply | Embedded Windows control path exists; preview parity unverified | X11 supervised control; Wayland control deliberately blocked for seat safety | Target-machine evidence; never loosen remote capability boundaries |
| Files, notifications, shortcuts and background work | Dedicated mobile acceptance still needed | Native OS behavior needs acceptance | Packaging and desktop integration need acceptance | Inventory each action and permission on actual target OS |

## Batch order

1. Deliver durable standalone iOS chat and draft restoration.
2. Close live Ollama sending and Windows voice/installer acceptance gaps already
   tracked, without duplicating active fixes.
3. Extend independent iOS conversations and tool execution through supported
   account and approval boundaries. Pairing is optional, not the default runtime.
4. Validate remaining shared desktop features on Windows and define Linux release
   gates for X11, Wayland, packaging, updates, voice and notifications.

Windows speech code exists even though electron/capabilities.cjs exposes an
Apple-only native speech capability. Those are distinct paths; the capability
flag alone is not evidence that Windows dictation is absent.

Each batch must record implementation, tests, signed artifact, distribution and
actual user-surface acceptance separately. No platform is declared at parity by
source inspection alone.
