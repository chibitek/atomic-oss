# System-wide dictation for Atomic (plan)

Status: approved by Erick Grau "as recommended" (section 6), 2026-10-02. Phase 1 (macOS MVP)
is built: see [`dictation.md`](dictation.md) for what shipped and its known limits.
Owner: Erick Grau. Applies to Atomic (chibitek/atomic), macOS first, Windows second.

## The ask

Erick, 2026-10-02: a separate command that works like Whisper or Mabel, but in every app, not just
Atomic. It should do more than transcribe: auto-correct, and while you dictate an email you can say
something to Atomic mid-stream ("Chibi, ...") and it listens, responds, takes commands and triggers
tasks and workflows.

## Summary and recommendation

Build option (c): a small native **Atomic Dictation** helper app bundled inside Atomic.app, written
in Swift, that owns the global hotkey, the microphone, streaming on-device transcription and text
insertion, and talks to Atomic's Electron main process over a local socket. Atomic owns everything
"intelligent": cleanup, per-app style, the command router to Chibi, engine choice and HIPAA policy.

- **Transcription:** Apple `SpeechAnalyzer` + `SpeechTranscriber` on macOS 26 (on-device, streaming,
  no download beyond Apple's managed asset), with Parakeet (FluidAudio, the engine Mabel already
  ships) as the higher-accuracy local option and the fallback for macOS 14/15. No cloud ASR by
  default; never in HIPAA mode.
- **Cleanup:** a fast local pass first (Apple Foundation Models, which Atomic already wraps in
  `Atomic Intelligence.app`), then optionally the person's own subscription engines through the
  existing tier ladder and silent failover. HIPAA mode pins cleanup to on-device only.
- **Command mode:** a wake phrase ("Chibi, ...") detected in the live transcript is cut out of the
  dictated text and sent to Chibi as a thread; the dictation keeps flowing into the document.
- **Reuse:** lift Mabel's proven pieces (warm Parakeet session, transcript-integrity chunking,
  fail-closed polish, dictionary, snippets, error classification) into the helper. Do not fork any
  third-party app wholesale. Handy (MIT, clean) and OpenWhispr (MIT, Electron like Atomic) are
  approved sources to borrow from; FluidVoice and VoiceInk are GPL and FluidVoice ships PostHog
  analytics, so they are reading references only (section 2).
- **Windows:** same Electron-side brain; a small Windows helper (C#/.NET or Rust) with
  `RegisterHotKey`/low-level hook, WASAPI capture, a local Parakeet or whisper.cpp model and
  `SendInput`/UI Automation for insertion. Ships one phase behind macOS.

MVP is about 3 to 4 weeks of one engineer for macOS (hotkey, streaming, local cleanup, insertion,
permissions, signing). Command mode is v2. Windows parity and context-rich per-app behavior are v3.

---

## 1. What exists

### 1.1 Mabel (erickgrau/Mabel)

Erick's own macOS dictation app, MIT licensed (copyright Chibitek, Inc.). Tauri 2 (Rust + a web UI),
about 18,400 lines of Rust in `src-tauri/src`, plus a Swift package `native/MabelASR`, an iOS
keyboard (`MabelIOS/`) and a visionOS sibling (`MabelSpatial/`). 134 commits; the last on `main` is
PR #37, merged 2026-09-08 (the local checkout at `~/repos/Mabel` is 10 commits behind, on a
detached HEAD with uncommitted edits in `native/`, and was not touched).

How it works today (Mac):

1. **Hotkey.** `tauri-plugin-global-shortcut` (Carbon `RegisterEventHotKey` under the hood).
   Default `Cmd+D`, rebindable; toggle or hold-to-talk.
2. **Capture.** `cpal` to a 16 kHz mono temp WAV (`recorder.rs`, `audio.rs`).
3. **Transcribe once on stop ("paste-once").** Engines: Parakeet TDT v2/v3 through FluidAudio
   0.15.6 (default, CoreML/ANE, in-process via `MabelASR`), WhisperKit 1.1.0 large-v3-turbo,
   a whisper.cpp sidecar, or Groq cloud Whisper with the person's key.
4. **Cleanup.** Rules first, then optional "Polish" through a `llama-server` sidecar on loopback
   port 18745 running Gemma 4 (E2B/E4B), with `accept_or_fail_closed` refusing outputs that
   invent or expand. Style modes, dictionary, snippets, transforms.
5. **Insert.** `paste.rs`: put text on the clipboard, `osascript` "System Events keystroke v using
   command down" (needs the Automation permission), fallback to a CGEvent Cmd+V if Accessibility is
   trusted, then restore the previous clipboard.
6. **Extras.** StoreKit Pro gate, Sign in with Stiki, Insights, Scratchpad, Connectors (MCP),
   companion cat, updater.

### 1.2 Why it "doesn't work perfectly": concrete failure points

From the code, `docs/features-and-bugs.md`, `docs/code-review-2026-05-12.md` and merged PRs #29,
#30, #32 and #37 (Mabel has no GitHub issues; bugs are tracked in PRs and docs):

| # | Failure | Root cause | Where |
|---|---|---|---|
| 1 | No live text; long wait after a long dictation | Streaming worker disabled since May ("shutdown hang"); every take is transcribed in one batch after stop | `recorder.rs` (`spawn_vad_worker` parked), code review 2026-05-12 |
| 2 | Take flashes Listening then Ready, nothing pastes, overlay says "Model not ready" | A doubled or repeated hotkey `Pressed` started a second stream or stopped after 50 to 250 ms; Parakeet rejects clips under 1 s; error classifier blamed the model | PR #29 |
| 3 | First take works, every later take is empty until quit | A new FluidAudio/WhisperKit manager per take re-bound the process-wide CoreML cache; take 2+ returned "" | PR #30 |
| 4 | Empty takes on the cloud engine | Keychain read returned `Ok("")` on a missing key; auth failure looked like silence | PR #32 |
| 5 | Long dictations turn into word salad | 15+ minute toggle takes sent as one WAV; Whisper windows conditioned on previous text hallucinate | PR #37 (`transcript_integrity.rs`: 20 s chunks, `--no-context`) |
| 6 | Shipped build broken on every Mac but Erick's | whisper.cpp sidecar rpaths pointed at the dev machine | `features-and-bugs.md` B5 (v1.0.5) |
| 7 | AI cleanup silently missing or slow | `llama-server` not bundled until later; Gemma 4 leaks its "thinking" channel and takes 1.6 to 10 s per sentence | code review; `~/repos/mabel-llm-test/results.md` (5 of 6 cases leaked reasoning) |
| 8 | Paste is fragile | Clipboard round trip plus AppleScript, fixed 50/150 ms sleeps, Automation prompt, rich clipboard degraded to text, secure fields and some Electron/Java apps ignore synthetic Cmd+V | `paste.rs` |
| 9 | Wrong language on short phrases | Whisper auto-detect on brief audio | `features-and-bugs.md` F12 |
| 10 | Hotkey collisions | `Cmd+D` is Bookmark in browsers, Duplicate in Finder, "Don't Save" in dialogs | settings default |

The pattern: the speech engines are good; the failures are in **session lifecycle** (hotkey races,
warm models, long takes), **batch-only transcription**, a **bolt-on LLM runtime**, and **clipboard
insertion**. A large share of recent effort went to the Pro catalog, StoreKit and gating rather than
the core loop.

### 1.3 mabel-scribe (chibitek/mabel-scribe)

A May 2026 fork of Mabel v1.1.3 for a clinical-scribe engagement (36 commits, last 2026-05-02,
branch `scribe/v0.4-bundle-llama-server`). Adds a BioMistral 7B medical-terminology pass and a
bundled static `llama-server`. MIT. It predates every fix above and is now described in Mabel's
README as a mirror. Reusable only as evidence that a bundled llama-server works; nothing new for
this plan.

### 1.4 mabel-llm-test

Not a git repo: three GGUF models (Gemma 4 E2B/E4B, SmolLM3 3B), a prompt, six sample transcripts
and `results.md` from 2026-05-01. Result: Gemma 4 E2B leaked chain-of-thought into 5 of 6 outputs
despite `--reasoning-budget 0`, at 1.6 to 10.3 s each. Lesson for this plan: the cleanup model must
be non-reasoning, structurally constrained, and fast; Apple Foundation Models or a small instruct
model with a strict output contract.

### 1.5 whisper.cpp (ggml-org/whisper.cpp)

Upstream clone at `~/repos/whisper.cpp`, last pulled 2026-04-19. MIT, maintained by Georgi Gerganov
and the ggml-org (the llama.cpp team), the reference C/C++ Whisper port, no telemetry. It is a
library, not an app. Relevant here as the **Windows** local engine and the fallback on Macs without
the ANE path. Its `examples/stream` shows sliding-window streaming but Whisper is not a native
streaming model; Parakeet or Apple's transcriber are better for live text.

### 1.6 What Atomic already has (origin/main a9c1e549)

- **In-app dictation.** `electron/speech.mjs` launches `Atomic Speech.app` (Swift,
  `electron/resources/speech-helper.swift`) through LaunchServices so TCC sees its own Info.plist;
  it streams NDJSON partials from `SFSpeechRecognizer` to the composer. Push-to-talk in calls is
  Control+Option (`src/lib/push-to-talk.ts`). It is macOS-only, app-window-only, and uses the
  legacy Speech framework. No global shortcut is registered anywhere in `electron/`.
  A separate, uncommitted branch (`dictation-shortcut`, worktree `~/repos/atomic-dictation-shortcut`)
  adds a configurable **in-app** dictation shortcut, default `Mod+D` (Cmd+D on macOS, Ctrl+D on
  Windows), in `src/lib/dictation-shortcut.ts`, with reserved-key and conflict checks. It is
  window-scoped (renderer keydown), not global.
- **On-device LLM.** `Atomic Intelligence.app` (`electron/resources/intelligence-helper.swift`,
  `server/apple-intelligence.ts`): Foundation Models over line-delimited JSON with streaming.
  This is the fast local cleanup path, already built, signed and notarized.
- **Engine tiers and silent failover** (`docs/chibitek/engine-tiers.md`): subscriptions first, API
  keys last, model classes Mezcal/Plata/Reposado/Añejo, local Ollama in Añejo.
- **HIPAA.** `ATOMIC_HIPAA_MODE=1` for the workspace or `hipaa: true` on a bot
  (`server/jev/redact.ts`); Jev already refuses to send anything off-device in either case.
- **Chibi and the MCP surface.** Threads can be started, messaged, waited on and interrupted
  (`docs/mcp-server.md`); mutations from Electron main carry the per-launch
  `X-Chibi-Desktop-Owner` capability (`electron/desktop-server-auth.cjs`).
- **Packaging.** Hardened runtime, notarized (`electron-builder.yml`, `notarize: true`), helper
  apps shipped as `extraResources`, `com.apple.security.device.audio-input` entitlement. Windows is
  an unsigned NSIS build pending Microsoft Trusted Signing.

So Atomic already solved two of Mabel's hardest problems (a signed bundled LLM and a signed
helper-app TCC identity). What it lacks is the system-wide part: global hotkey, streaming engine,
insertion into other apps, and the command router.

---

## 2. Third-party vetting

Rule: no code from suspicious actors, and nothing that cannot ship inside a closed, paid Chibitek
product. Each repo was cloned shallowly and searched for analytics SDKs, network endpoints,
licensing checks and binary blobs; maintainer and activity data came from the GitHub API. All counts
are as of 2026-10-02. Nothing malicious was found in any of them.

| Repo | Maintainer | License | Activity | Stack and engines | Network and telemetry | Verdict |
|---|---|---|---|---|---|---|
| **Handy** (cjpais/Handy) | CJ Pais, individual, account since 2012, maintains the `transcribe-rs` and `transcribe.cpp` engines it uses | MIT | 32.6k stars, 188 open issues, pushed 2026-10-02, release every 1 to 3 weeks (v0.9.7, 2026-09-18) | Tauri 2 (Rust + React); Whisper, Parakeet v2/v3, Moonshine (streaming), SenseVoice, Canary; clipboard + `enigo` paste; `rdev`/`handy-keys` hotkeys; optional OpenAI-compatible or Apple Intelligence cleanup; macOS and Windows | None found. Only model downloads from `blob.handy.computer` (author's server) and the GitHub updater feed | **Safe to adopt as a source of code.** Best reference for the Windows helper and engine handling |
| **OpenWhispr** (OpenWhispr/openwhispr) | OpenWhispr org (created 2026-01), main author gabrielste1n; a company with a cloud product | MIT | 9k stars, 400 open issues, pushed 2026-10-02, release every 1 to 2 weeks | Electron + React with small Swift/C paste and key helpers (closest to Atomic); whisper.cpp fork, Parakeet via sherpa-onnx, llama.cpp; many cloud ASR options | No analytics found in the desktop app (`telemetryEnabled` defaults false and is unused). Cloud paths to its own service and to a third-party streaming service, `orukeet.gizmovoice.ai`; Google, Microsoft, Slack, Linear OAuth; build pulls nircmd, yt-dlp, Qdrant, llama.cpp; a dev LAN IP left in `SelfHostedPanel.tsx` | **Safe to borrow from, with care.** Lift helpers (Windows fast paste) only; never ship its cloud, Orukeet or OAuth code, and never in HIPAA mode |
| **FluidVoice** (altic-dev/FluidVoice; Erick's fork is 492 behind, 1 ahead) | "ALTIC", account created 2025-08, no company, effectively anonymous; real co-contributors | GPL-3.0 | 11.9k stars, 104 open issues, very active, release every 1 to 2 weeks | Swift; Parakeet via altic's own FluidAudio fork, whisper.cpp, Apple SpeechAnalyzer; command and rewrite modes | **PostHog** (`eu.i.posthog.com`, key hard-coded in Info.plist), an always-on daily activity signal, detailed analytics on by default; user-triggered posts of raw and cleaned transcripts to `altic.dev`; closed "exclusive model" upsell; prebuilt WebRTC `.a` checked in | **Reference only.** GPL blocks a closed product; anonymous maintainer and default-on analytics fail the rule |
| **VoiceInk** (Beingpax/VoiceInk) | Prakash Joshi "Pax", individual, almost sole author | GPL-3.0 (open core; paid builds) | 6.6k stars, 135 open issues, very frequent releases | Swift; whisper.cpp, Parakeet (upstream FluidAudio), Apple SpeechAnalyzer; event-tap hotkey; clipboard + Cmd+V; reads app context with SelectedTextKit/AXSwift | No analytics SDK. License checks to `api.polar.sh`, Sparkle updates, announcements JSON; uses a private Apple framework (MediaRemote) to pause music | **Reference only.** Clean code, but GPL and its paid license gate |
| **voicebox** (jamiepine/voicebox; Erick's fork is 33 behind, 0 ahead) | Jamie Pine (Spacedrive), credible | MIT | 56k stars, 711 open issues, last push 2026-08-09, last release 2026-04-25 (stalled) | A voice-cloning and TTS studio first; dictation is secondary; Tauri + a PyInstaller Python backend with PyTorch/MLX/ROCm | None found; account link to `voicebox.sh` and GitHub updater | **Reference only.** Wrong tool for dictation and far too heavy to bundle. Possibly interesting later for Chibi's spoken voice |
| **Whispering** (EpicenterHQ/epicenter) | Braden Wong | AGPL-3.0-or-later | active | Svelte/Tauri | Monorepo ships a PostHog reverse proxy; assume analytics | **Avoid.** AGPL |
| **Superwhisper**, Wispr Flow | companies | closed | n/a | n/a | n/a | Product references only |

First-party and library dependencies this plan would use:

| Component | Owner | License | Notes |
|---|---|---|---|
| Apple `SpeechAnalyzer` / `SpeechTranscriber` / `DictationTranscriber` | Apple | system framework | Fully on-device; models managed by `AssetInventory`; volatile then final streaming results; word timings. Published tests: LibriSpeech WER 2.12% clean / 4.56% other vs Whisper Small 3.74% / 7.95% at about 3x the speed; a 40-speaker Mac test showed 1.98% vs 4.28% for whisper.cpp small.en with similar end-of-speech latency (about 125 ms median). Both are read English; no published comparison with Parakeet. **Gap:** `AnalysisContext.contextualStrings` biases only `DictationTranscriber`, not `SpeechTranscriber` |
| FluidAudio (FluidInference) | FluidInference | Apache-2.0 | Parakeet on CoreML/ANE; already pinned in Mabel (0.15.6). Use upstream, not altic's fork |
| WhisperKit (Argmax) | Argmax | MIT | Already in Mabel; optional |
| whisper.cpp (ggml-org) | Georgi Gerganov / ggml-org | MIT | Windows and fallback engine |
| sherpa-onnx (k2-fsa) / `transcribe-rs` (cjpais) | k2-fsa / CJ Pais | Apache-2.0 / MIT | Parakeet on Windows |
| Mabel (`native/MabelASR`, Rust modules) | Chibitek, Inc. | MIT | Our own code; reuse freely |

Conclusion: no third-party app is adopted wholesale. Handy and OpenWhispr (MIT) are the approved
sources to borrow code from, with attribution in `NOTICE`; FluidVoice, VoiceInk and Whispering
are read-only references because of license and telemetry; voicebox is out of scope.

---

## 3. Options compared

| | (a) Extend Mabel | (b) Adopt or fork an OSS app | (c) Native helper inside Atomic | (d) Apple speech + local LLM only |
|---|---|---|---|---|
| What it is | Keep Mabel as the system dictation app; add a socket to Atomic for commands | Fork VoiceInk/Handy/OpenWhispr/FluidVoice and wire it to Atomic | New Swift `Atomic Dictation.app` inside Atomic.app; brains in Electron/server | Pure on-device: SpeechTranscriber + Foundation Models, no subscriptions |
| Build cost | Medium (2 to 3 wks to add streaming + command bridge) but carries Tauri, StoreKit, Pro gate, 18k lines | Low to start, high to own: rebrand, strip their licensing/telemetry, track upstream; GPL forks cannot ship closed | Medium (3 to 4 wks MVP) reusing Mabel's Swift ASR and Atomic's helper pattern | Low (subset of c) |
| Quality | Good ASR, batch only today; cleanup weak (Gemma) | Varies; best are good (Parakeet/Whisper + LLM cleanup) | Best: streaming ASR + Atomic's engines + context | Good ASR on 26; cleanup limited by a ~3B model |
| Latency | 1 to 10 s after stop (batch + Gemma) | 0.3 to 2 s typical | Live partials; final text 200 to 600 ms after release with local cleanup | Same as (c) for ASR; cleanup ~0.3 to 1 s |
| Privacy / HIPAA | On-device by default; Groq optional | Depends on fork; several have cloud modes and telemetry to strip | On-device ASR always; cloud cleanup only via the person's engines and never in HIPAA mode | Fully on-device |
| Windows parity | None (Tauri could, but ASR stack is Apple-only) | Handy and OpenWhispr are cross-platform; VoiceInk and FluidVoice are Mac-only | Shared brain; per-OS thin helper | None on Windows |
| Command mode | Needs a new bridge into Atomic | Needs a new bridge into Atomic | Native: same process tree as Chibi | Needs Atomic anyway |
| Maintenance | Two apps, two updaters, two permission sets, two brands | Upstream drift and license risk | One app, one updater, one release (rides `pnpm release:mac`) | One app |
| Verdict | Not recommended as the product; mine for code | Reference only | **Recommended** | Becomes the HIPAA and offline profile of (c) |

Why not (a): the value Erick asked for (commands to Chibi, workflows, his subscriptions) lives in
Atomic. Two separately installed and permissioned apps doubles the support surface, and Mabel's
weak spots are exactly the ones (c) rebuilds anyway. Mabel can stay a consumer product with its own
roadmap; Atomic should import its engine code, not depend on it.

Why not (b): see vetting. Even the clean, permissive candidates would have to be rebranded,
stripped of their own update and licensing paths, and kept in sync with upstream, for roughly the
cost of writing the thin helper ourselves; and the GPL ones cannot ship inside a closed paid build.

---

## 4. Recommended architecture

```
 ┌────────────────────────── Atomic.app ───────────────────────────────────────┐
 │                                                                             │
 │  Contents/Library/LoginItems/Atomic Dictation.app   (Swift, LSUIElement)    │
 │   ├─ Hotkey: CGEventTap (Input Monitoring) or Carbon hotkey (no prompt)     │
 │   ├─ Mic: AVAudioEngine, voice processing on                                │
 │   ├─ ASR: SpeechAnalyzer/SpeechTranscriber (26+) | Parakeet (FluidAudio)    │
 │   ├─ Wake-phrase spotter on the live transcript ("Chibi, ...")              │
 │   ├─ Context: frontmost app bundle id, focused element role, selection (AX) │
 │   ├─ Insert: AX setValue / selected-text replace, else paste, else typing   │
 │   └─ HUD: small non-activating panel near the caret                         │
 │          ▲  Unix socket, 0600, per-launch token                             │
 │          ▼                                                                  │
 │  Electron main (electron/dictation.mjs)                                     │
 │   ├─ settings, per-app profiles, permission UI, HIPAA flag                  │
 │   └─ owner capability header ───────────► server (Node)                     │
 │                                            ├─ /api/dictation/cleanup        │
 │                                            │    tier "Dictation": Apple FM → │
 │                                            │    local Ollama → subscriptions │
 │                                            └─ /api/dictation/command        │
 │                                                 → Chibi thread (Orchestrator)│
 └─────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Process model

- `Atomic Dictation.app` is a bundled helper (bundle id `com.chibitek.atomic.dictation`), registered
  with `SMAppService.loginItem` so it can run at login even with Atomic's window closed, and so TCC
  grants (Microphone, Accessibility, Input Monitoring) attach to a stable signed identity. This is
  the same lesson `speech.mjs` documents: a loose binary without its own Info.plist gets killed by
  TCC.
- It is long-lived and keeps the ASR model warm (Mabel PR #30: never rebuild the CoreML session per
  take; soft-reset decoder state only).
- Transport: a Unix domain socket in `~/.atomic-app/run/` (directory 0700), framed NDJSON like the
  existing helpers. Electron main creates the socket and writes a random token to a 0600 file the
  helper reads; every message carries it. The helper never talks to the server directly and never
  holds the owner capability; Electron main adds `X-Chibi-Desktop-Owner` on its behalf, so the
  helper cannot do anything the desktop owner could not.
- If Atomic is not running, the helper still dictates (on-device ASR plus Apple FM cleanup if it
  is linked directly) and shows "Atomic is closed" for commands.

### 4.2 Global hotkey (configurable, not Cmd+D)

- Cmd+D stays the in-app shortcut (`DEFAULT_DICTATION_SHORTCUT = "Mod+D"` on the
  `dictation-shortcut` branch) and Mabel's default; the system one must differ. The Settings
  recorder for the system hotkey reuses that branch's reserved and conflict checks, and also rejects
  the in-app shortcut itself.
- Default: **hold Right Option** (push-to-talk), **double-tap Right Option** to latch hands-free.
  Modifier-only and Fn/Globe triggers need a `CGEventTap`, which needs Input Monitoring. Offer a
  chord alternative (`Control+Option+Space`) through `RegisterEventHotKey`, which needs no
  permission, for people who decline Input Monitoring.
- Do not take the Globe/Fn key by default: macOS uses it for its own dictation and emoji.
- Debounce exactly as Mabel PR #29 learned: claim the Recording state under one lock, ignore key
  repeat, serialize start/stop, and pad or discard sub-300 ms takes instead of erroring.
- Esc while recording cancels the take; nothing is inserted.

### 4.3 Streaming transcription

- **macOS 26+: `SpeechAnalyzer` with `SpeechTranscriber`** (`reportingOptions: .volatileResults`,
  `attributeOptions: .audioTimeRange`). Volatile results drive the HUD and the wake-phrase spotter;
  finalized results are what gets cleaned and inserted. Models are system-managed through
  `AssetInventory` (no app-side model files to sign or update).
- Custom vocabulary: `AnalysisContext.contextualStrings` only biases `DictationTranscriber`, not
  `SpeechTranscriber`. When the person's dictionary matters (names, drugs, client names) use
  `DictationTranscriber` with contextual strings, or Parakeet, and always apply the dictionary as
  deterministic replacements in the cleanup pass (4.4).
- **Parakeet TDT v3 via FluidAudio** as the selectable high-accuracy engine and the engine on
  macOS 14 and 15. Port `MabelASR`'s warm-session code. Streaming via FluidAudio's streaming ASR
  manager; if that is not mature at build time, use VAD-bounded 5 to 20 s chunks (Mabel PR #37
  integrity rules) so partials still appear.
- Legacy `SFSpeechRecognizer` (what Atomic Speech uses today) only as the last fallback on macOS 12
  and 13.
- No cloud ASR in v1. If ever added it is opt-in per person, never in HIPAA mode, and runs through
  the person's own key.
- Long sessions: chunk on silence, never feed earlier text as decoder prompt (Mabel PR #37), and
  drop low-confidence segments rather than invent.

### 4.4 AI cleanup and auto-correction

Two passes, so text appears fast and gets better only when it is safe to:

1. **Deterministic pass in the helper, always:** filler removal ("um", "uh"), spoken punctuation
   ("comma", "new paragraph"), self-correction collapse ("Tuesday, no, Wednesday"), the person's
   dictionary replacements and snippets, number and date formatting. Zero latency, no model.
2. **Model pass, per profile:** a new tier, **Dictation**, with its own ladder:
   - on-device first: Apple Foundation Models through the existing `Atomic Intelligence.app`, then
     a local Ollama model (Añejo class);
   - then, only if the profile allows and HIPAA is off, the person's subscription engines in the
     same order the tier ladder already walks (Reposado or Añejo class: fast and cheap), with silent
     failover; API keys last, within gateway budget.
   - Hard latency budget (default 800 ms for short takes). If the model is late, insert the
     deterministic text and offer the polished version as a one-key "Replace" in the HUD.
   - Output contract: plain text only, length within plus or minus 20 percent of input, no new
     named entities or numbers. Reuse Mabel's `accept_or_fail_closed` checks; on failure keep the
     deterministic text. Use non-reasoning settings (mabel-llm-test showed reasoning leaks).
- HIPAA mode (workspace or a "HIPAA" dictation profile): model pass is on-device only (Apple FM or
  local Ollama). Nothing about the audio or text leaves the Mac; no transcript is stored.

### 4.5 Typing into any app

Order of attempts, chosen per app and remembered:

1. **Accessibility insert.** Focused element via `AXUIElementCopyAttributeValue(kAXFocusedUIElement)`;
   if it supports `kAXSelectedTextAttribute` set it (replaces the selection or inserts at caret).
   Works in native Cocoa text views, Mail, Notes, Pages, Messages, most browsers' plain fields.
2. **Paste.** Save the full pasteboard (all types, not just text; Mabel's known gap), write ours
   with a transient/concealed marker so clipboard managers skip it, post Cmd+V with `CGEvent`
   (Accessibility, no AppleScript, so no Automation prompt), restore after the target reads it.
   Needed for Electron apps (Slack, VS Code), Google Docs, Office.
3. **Synthetic typing** with `CGEventKeyboardSetUnicodeString` in small batches, for terminals and
   apps that block paste.
- Never type into secure text fields (`AXSecureTextField` or secure input enabled): refuse and show
  why.
- Streaming insert (text appearing as you talk) is opt-in per app in v2; default inserts once per
  utterance, which avoids fighting autocorrect and undo in the target app.

### 4.6 Command mode ("Chibi, ...")

- The spotter watches volatile and final segments for the wake phrase at an utterance boundary:
  "Chibi," or "Hey Chibi" (configurable; a second word like "Atomic" is allowed). Requiring a pause
  before it plus the comma-like prosody avoids false triggers on "I asked Chibi about it".
- From the wake phrase to the next pause (or "thanks Chibi" / "back to dictation") is the
  **instruction**. It is removed from the dictated stream; text before and after keeps flowing into
  the document.
- The helper sends `{instruction, context}` to Electron main, which posts it to
  `/api/dictation/command`; the server starts (or reuses) a Chibi thread in a "Dictation" channel,
  the Orchestrator tier picks the engine, and Chibi delegates to bots and workflows as it already
  does. Context is only what the person allowed (4.7).
- Responses: a HUD toast with Chibi's short reply and a link to the thread; optional spoken reply
  through Atomic's existing TTS when the person is not in a text field. Long work runs in the
  background and notifies as threads do today.
- Commands that act on the document itself ("Chibi, make that last paragraph more formal",
  "Chibi, translate the selection to Spanish") come back as a replacement offered in the HUD, never
  applied silently.
- Anything side-effectful (send, delete, pay, post) goes through Atomic's existing approval levels.
  A voice command never bypasses `docs/approval-levels.md`.
- Built-in local intents, handled in the helper without a model: "new line", "new paragraph",
  "scratch that", "press enter", "stop dictation".

### 4.7 Context and permission prompts

| Context | How | Default | Prompt |
|---|---|---|---|
| Frontmost app (bundle id, name) | `NSWorkspace.frontmostApplication` | on | none needed |
| Focused field role and placeholder | AX | on | covered by Accessibility |
| Selected text | AX `kAXSelectedTextAttribute`; fallback Cmd+C with pasteboard restore | off until first use | "Let Atomic read the text you select when you talk to Chibi?" once per app, remembered |
| Surrounding text (a few hundred chars around the caret) | AX `kAXValueAttribute` + range | off | per app, explicit |
| Window title / URL | AX title; browser URL via AX | off | per app |
| Screen contents | not in scope | never | n/a |

Rules: context is read only at the moment of a command or a cleanup that needs it, is sent only to
the engine handling that turn, is never stored outside the Chibi thread it belongs to, and in HIPAA
mode is never sent off-device. A visible indicator in the HUD shows when context was attached.

### 4.8 Per-app behavior

Profiles keyed by bundle id, editable in Settings, with sensible defaults:

| App group | Style | Insert | Notes |
|---|---|---|---|
| Mail, Outlook, Gmail in a browser | Professional, full sentences | AX, then paste | sign-off left to the person |
| Slack, Teams, Messages | Casual, no trailing period | paste | "press enter" sends only if the person enabled it |
| VS Code, Cursor, Xcode, terminals | Literal; no model pass; code-aware punctuation | typing for terminals | "camel case", "snake case" commands |
| Notes, Pages, Word, Docs | Neutral | AX or paste | |
| EHR / clinical apps (list set by an Administrator) | Forced HIPAA profile | AX or paste | on-device only, no context sent |
| Password and secure fields | disabled | n/a | always |

Profiles are also where a person turns streaming insert, context and the model pass on or off.

### 4.9 macOS permissions

| Permission | Why | Granted to | When asked |
|---|---|---|---|
| Microphone | capture | Atomic Dictation.app (Info.plist `NSMicrophoneUsageDescription`) | first take |
| Speech Recognition | only if the legacy `SFSpeechRecognizer` fallback is used | helper | fallback only |
| Accessibility | insert text, read focus and selection, post Cmd+V | helper | onboarding step, with a "why" screen; deep link `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` |
| Input Monitoring | modifier-only or Fn hotkeys via CGEventTap | helper | only if the person picks such a hotkey |
| Automation (System Events) | not needed; we do not use AppleScript to paste | n/a | never |

Onboarding checks each with the real API (`AVCaptureDevice.authorizationStatus`,
`AXIsProcessTrustedWithOptions`, `CGPreflightListenEventAccess`) and shows live status, so a
missing grant is never reported as a model or engine error (Mabel PR #29 and #32 lesson).
Managed Macs: Datto RMM / MDM can pre-approve Accessibility and Input Monitoring for
`com.chibitek.atomic.dictation` with a PPPC profile (Microphone cannot be pre-granted by MDM, only
allowed to prompt). Add the profile to `docs/chibitek/mdm`.

### 4.10 Signing and notarization

- Build the helper with Xcode or `swiftc` in `scripts/`, like `build-intelligence-helper.mjs`,
  universal (arm64 + x86_64) where the ASR path allows; the FluidAudio/ANE path is arm64-only, so
  Intel Macs get the Apple transcriber only.
- Place it at `Atomic.app/Contents/Library/LoginItems/Atomic Dictation.app`; electron-builder signs
  nested bundles inside-out with the Developer ID Application identity, hardened runtime, its own
  minimal entitlements (`com.apple.security.device.audio-input` only; no JIT, no
  disable-library-validation, unlike the Electron app), and notarizes and staples with the app.
- The helper must keep a stable designated requirement across updates, or macOS drops its
  Accessibility grant on every update (a common dictation-app bug). Same team id, same bundle id,
  same signing identity.
- Updates ride Atomic's updater and `pnpm release:mac`; no second updater.
- Windows: the helper is signed with Trusted Signing once that identity clears; until then it ships
  unsigned in the internal ring like the rest of the Windows build (SmartScreen and some EDR tools
  flag unsigned keyboard hooks; plan for that in the Datto rollout).

### 4.11 Windows parity

Same Electron main and server pieces; a Windows helper replaces the Swift one:

| Concern | Windows approach |
|---|---|
| Hotkey | `RegisterHotKey` for chords; `WH_KEYBOARD_LL` hook for hold-to-talk |
| Capture | WASAPI |
| ASR | Parakeet via sherpa-onnx or Handy's `transcribe-rs` (both permissive), or whisper.cpp; on-device |
| Insert | UI Automation `ValuePattern`/`TextPattern` where writable, else clipboard + `SendInput` Ctrl+V (see OpenWhispr's `windows-fast-paste.c` and Handy's `paste_tx/windows.rs`, both MIT), else `SendInput` Unicode |
| Context | UI Automation focused element and selection |
| Cleanup | Same server endpoint; local Ollama instead of Apple FM |

Win+H (Windows voice typing) is the built-in alternative but is not scriptable and sends audio to
Microsoft online services for most languages, so it is not used.

---

## 5. Phased plan

Estimates are one engineer working with Atomic's agents, including tests and a signed internal
build.

### MVP (macOS, about 3 to 4 weeks)

- Helper app skeleton, login item, socket bridge to Electron main, settings page, permission
  onboarding with live checks. (1 wk)
- Hotkey (hold Right Option, chord fallback), debounce rules, HUD. (3 days)
- ASR: SpeechTranscriber on 26+, Parakeet warm session ported from MabelASR, SFSpeech fallback;
  chunking and integrity rules. (1 wk)
- Deterministic cleanup + Apple FM model pass with the fail-closed contract; HIPAA forces local.
  (3 days)
- Insertion ladder (AX, paste with full pasteboard restore, typing), secure-field refusal. (3 days)
- Signing, notarization, PPPC profile, internal ring release. (2 days)
- Exit test: dictate into Mail, Slack, VS Code, Chrome (Gmail), Terminal and Word; 20 consecutive
  takes without quitting; a 10-minute take without salad; deny each permission and see the right
  message.

### v2 (about 3 weeks)

- Command mode: wake-phrase spotter, `/api/dictation/command`, Dictation channel, HUD replies,
  selection-aware edits returned as replacements, approval levels honored.
- Dictation tier ladder with subscriptions and silent failover; latency budget with late "Replace".
- Per-app profiles with defaults and Settings editor; dictionary and snippets synced with Atomic's
  memory.
- Optional streaming insert per app.

### v3 (about 4 to 6 weeks)

- Windows helper (hotkey, WASAPI, Parakeet/whisper.cpp, UI Automation insertion), signed when
  Trusted Signing clears; Datto component.
- Context levels (surrounding text, window title/URL) with per-app consent.
- Workflows by voice ("Chibi, run the client meeting prep for Relevate") mapped to routines.
- Spoken replies with echo cancellation (voice processing I/O) so Chibi can talk back while the mic
  is open.
- Admin policy: Administrators set org-wide HIPAA app lists, allowed engines and context limits via
  managed prefs.

---

## 6. Decisions for Erick

1. **Approve option (c)** (native helper inside Atomic) over extending Mabel or forking an OSS app.
2. **Mabel's future:** keep it as a separate consumer product, or freeze it and fold its engine code
   into Atomic? This plan assumes code reuse either way; both are MIT and Chibitek-owned.
3. **Default hotkey:** hold Right Option (needs Input Monitoring) or a chord such as
   Control+Option+Space (no extra permission)?
4. **Wake phrase:** "Chibi," alone, or also "Hey Atomic"? Spoken replies on by default or off?
5. **Minimum macOS:** require macOS 26 for the MVP (Apple transcriber + Foundation Models, smallest
   build) and add Parakeet for 14/15 in v2, or ship both in the MVP?
6. **Cloud cleanup default:** on-device only by default with subscriptions opt-in, or subscriptions
   on by default outside HIPAA mode?
7. **HIPAA switch:** Atomic has no user-facing HIPAA switch yet (only `ATOMIC_HIPAA_MODE=1` and
   per-bot `hipaa`). Should dictation add a visible workspace-level HIPAA toggle for Administrators?
8. **Distribution:** Atomic is internal today. If dictation is meant for a paid client product,
   confirm now, because it rules out GPL code and decides whether Windows waits for Trusted Signing.

## Appendix: sources read

- `~/repos/Mabel` (origin/main 33f89ea): README, `docs/features-and-bugs.md`,
  `docs/code-review-2026-05-12.md`, `src-tauri/src/{paste,recorder,llm,polish,transcript_integrity}.rs`,
  `native/MabelASR/Package.swift`, PRs #29, #30, #32, #37.
- `~/repos/mabel-scribe`, `~/repos/mabel-llm-test/results.md`, `~/repos/whisper.cpp`.
- Atomic origin/main a9c1e549: `electron/speech.mjs`, `electron/resources/speech-helper.swift`,
  `electron/resources/intelligence-helper.swift`, `server/apple-intelligence.ts`,
  `server/jev/redact.ts`, `electron/desktop-server-auth.cjs`, `electron-builder.yml`,
  `build/entitlements.mac.plist`, `docs/voice-mode.md`, `docs/mcp-server.md`,
  `docs/chibitek/{README,engine-tiers,windows}.md`.
- Third-party repos and Apple documentation as cited in section 2.
