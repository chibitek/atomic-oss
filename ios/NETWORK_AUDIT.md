# Network address audit — Atomic iOS companion

Every address this app can reach after the Chibitek rebrand, and why it's
still there. Removed: the hosted-HTTPS pairing route (the original author's
relay). Kept: local network, Tailscale, manual address entry, six-digit code.

## Removed

- **Hosted HTTPS relay** (`CompanionEndpointKind.hosted`, `https://*.openmausbot.com`
  pairing links, `Connection.parse` treating any `https://` input as a
  first-class route). Deleted from `CompanionCore/Endpoint.swift`,
  `Failover.swift`, `Client.swift`, `PairingView.swift`,
  `ShareExtension/ShareViewModel.swift`. This was the only route that left
  the user's own network — it dialed a third-party relay server the
  original author operated. Nothing in the app replaces it.

## Kept (every address the shipped app can still contact)

| Address | Where it goes | Why it stays |
|---|---|---|
| `192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`, `*.local` (LAN + Bonjour, `_openmausbot._tcp`) | The user's own computer on the same LAN | Local pairing/chat, the primary connection path. ATS is scoped to this with `NSAllowsLocalNetworking: true` — ordinary private-range addresses only, no wildcard exception. |
| `*.ts.net` (Tailscale MagicDNS) | The user's own computer over their private tailnet | Explicit user opt-in requirement (`docs/ios-companion.md`); the phone reaches the Mac/PC from outside the LAN without any third-party relay. ATS carries one narrow exception: `NSExceptionDomains: ts.net` with `NSIncludesSubdomains` — nothing else is exempted from HTTPS. |
| Manually entered host:port | Whatever address/port the user types in | User-typed, not app-supplied. The user is trusting their own entry, same as typing a URL in a browser. |
| Six-digit pairing code | Resolves to whichever of the above route the paired computer already advertised (LAN/Bonjour/Tailscale) | Not a separate network destination — it's a lookup key into the existing pairing list, no new address involved. |
| `.well-known/openmausbot/environment`, `app == "openmausbot"` health check, `_openmausbot._tcp` Bonjour service name | Still dialed only at the LAN/Tailscale/manual addresses above | These are compatibility identifiers, not addresses — they're how the phone confirms the box on the other end of an address it already trusts is really the paired desktop app, not a third-party server. Renaming them would break pairing with the existing (unmodified) desktop app; left as-is deliberately. |

## Third-party service, user's own key

| Address | Where it goes | Why it stays |
|---|---|---|
| `api.elevenlabs.io` (`Sources/CompanionCore/ElevenLabs.swift`) | ElevenLabs' text-to-speech API, called straight from the phone | Not the original author's infrastructure — a third-party service the user configures with their own ElevenLabs API key (Walkie voice replies). No key, no calls. Kept because it's the user's account and their credential, not a vendor relay. |
| `wss://api.elevenlabs.io/v1/speech-to-text/realtime` (`Sources/CompanionCore/PocketChibi/PocketChibiSpeech.swift`) | ElevenLabs Scribe, called straight from the phone | Only while someone speaks to a paired Pocket Chibi, after a tap on its screen or during a live conversation started with its button. Same key as above. Sends that question's audio and receives its text. |

## Pocket Chibi (only after pairing one)

| Address | Where it goes | Why it stays |
|---|---|---|
| Bluetooth LE service `7C1B0001-5A3E-4E0B-9C52-C41B17EC0DE5` (`App/PocketChibiCentral.swift`) | The person's own Pocket Chibi | Bonded with a six-digit code. Not an internet address. |
| `_pocketchibi._tcp` listener on the local network (`Sources/CompanionCore/PocketChibi/PocketChibiLink.swift`) | Accepts only the paired Pocket Chibi, by TLS 1.2 with a key made at pairing | The secondary link. It exists only while Atomic is open, Bluetooth is not connected and a network was saved on the device. |

## Chibitek feedback (only when the person sends a report)

| Address | Where it goes | Why it stays |
|---|---|---|
| `https://auth.example.invalid/api/feedback`, `/api/feedback/upload` (`Sources/CompanionCore/Feedback.swift`) | Chibitek's feedback intake in Stiki, which forwards to the Mochii Feedback project | Settings > Send Feedback. Called only when the person taps Send. Carries what they typed, an optional email, the app version, iOS version, iPhone model, release ring, and only if they leave the toggles on, a screenshot of the screen and a short diagnostics summary. No pairing secret, computer address or account is sent. |

## Not present

No analytics SDK, no crash reporter, no update-check ping, no push-notification
relay beyond Apple's own APNs (used for the existing local notification
entitlement), no telemetry endpoint, and no vendor relay server of any kind.
