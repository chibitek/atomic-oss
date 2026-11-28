# iPhone that does not feel remote

Plan for making the Atomic iPhone companion (`ios/`) feel like a native app,
the way Grok Bot on iPhone does, while the Mac (or the always-on server) stays
the source of truth. Nothing here is built yet.

## What makes Grok Bot on iPhone feel native

- Every conversation is there on launch, including old ones, with no
  connecting spinner.
- New messages appear at once, and a push arrives with the app closed.
- It keeps working with the computer off, because Grok Bot runs in its cloud.

## Where the companion is today

| Area | Today | Code |
|------|-------|------|
| Live updates | Server-sent events from `GET /api/events` with a resume cursor | `ios/Sources/CompanionCore/Session.swift`, `server/index.ts` (`/api/events`) |
| History | First load is the last 50 messages per thread; older pages load on scroll (`before`, `around`) | `Client.swift` |
| Offline | Nothing on disk. A cold launch without a connection shows nothing | `Store.swift` is in memory only |
| Resume | The cursor is in memory; the Mac keeps 500 events in memory with a per-process stream id, so a relaunch, a Mac restart or a long gap forces a full reload | `server/index.ts` (`REPLAY_MAX`) |
| Notifications | Local only, while the app is open or for 25 seconds after it goes to the background | `App/Notifications.swift` |
| Push | None. No `aps-environment`, no device token, no relay | `server/notify.ts` expects "a relay" |
| Reconnect | 1, 2, 4 ... 15 second backoff, no jitter, no reaction to network changes | `Session.swift` |

## The plan

### 1. History on the phone (offline cache)

Store threads and messages on the phone in SQLite (GRDB) inside the app group
`group.com.chibitek.atomic.shared`, keyed by computer id, thread id and
message id. Save the sync cursor with them. A cold launch renders from the
cache first, then syncs. Revoking the device on the Mac, or unpairing on the
phone, wipes that computer's cache. The share extension and widgets read the
same store.

### 2. Cheap catch-up on the Mac

Add a durable, per-workspace change sequence that survives a harness restart,
and `GET /api/sync?since=<seq>&limit=<n>`: the threads and messages that
changed since that sequence, oldest first, paged. It replaces the reliance on
the 500-event in-memory buffer; `/api/events` stays for live frames and tells
the phone the latest sequence. On Wi-Fi and power, the phone backfills older
pages of every thread in the background until it holds the full history. The
route is added to the companion allowlist (`companion/src/routes.ts`) on
purpose and returns only what the paired device may see.

### 3. Push through a Chibitek-owned relay

No third-party push service and nothing run by the upstream author.

- **Phone.** `aps-environment` entitlement on `com.chibitek.atomic.companion`,
  `registerForRemoteNotifications`, and the device token sent to the Mac
  through a new companion route, stored hashed beside the device record.
- **Mac.** `server/notify.ts` sends each notification to the relay: the
  thread id, the bot name and a category, no message text unless Erick turns
  that on. Each Mac signs its requests with a key made at pairing.
- **Relay.** A small service on Railway, beside `chibitek-gateway`, that
  holds Chibitek's APNs `.p8` key in Railway environment variables, checks
  the Mac's signature, and forwards to APNs. It stores nothing but a rate
  limit counter.
- **Tap.** A push opens the thread, which syncs from the cache outward.

The notification categories the app already uses (approvals, questions,
replies) carry over unchanged.

### 4. Reconnect that feels instant

Jitter on the backoff; an immediate retry when `NWPathMonitor` reports a
network change (Wi-Fi to cellular, VPN up); a clear "Mac asleep, showing saved
history" state instead of a spinner; and a `BGAppRefreshTask` that pulls
`/api/sync` so the phone is current when opened.

### 5. Two modes, one app

The phone already stores several addresses per computer and fails over
between them. Mode A is the Mac, over the LAN or Tailscale. Mode B is the
always-on server (`always-on-server.md`), with the same API. When a server is
paired the phone prefers it, so history, pushes and routines keep working with
the Mac off. Pushes come from whichever one is running the bots.

## Order

1. `/api/sync` and the durable change sequence on the Mac, with tests.
2. The phone cache and cursor, rendering from cache on launch.
3. Background backfill and reconnect behaviour.
4. APNs: after the `com.chibitek.atomic.companion` App ID and group are final
   (Erick's rebrand in `feat/ios-atomic`), then the Railway relay, then the
   Mac and phone halves.

Steps 1 to 3 do not depend on the rebrand; step 4 does, because the push
entitlement belongs to the final App ID.

## What Erick needs to do for push

Create the APNs key once in the Apple Developer account
(https://developer.apple.com/account/resources/authkeys/list), enable Push
Notifications on the `com.chibitek.atomic.companion` App ID
(https://developer.apple.com/account/resources/identifiers/list), and put the
key in the relay's Railway variables. The key never goes in the repository.
