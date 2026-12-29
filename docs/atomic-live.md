# Atomic Live

Atomic Live lets a person drive This computer live with a bot: say or type what
to do, watch it happen, and take over at any moment. It is Atomic's own code.
The ideas behind several parts are adapted from two MIT-licensed projects,
Opensky (github.com/saadkamal/opensky, forked to chibitek/opensky) and
Freefall (github.com/walidboulanouar/freefall, forked to chibitek/freefall),
and Hover (github.com/promptadvisers/hover);
see NOTICE. No code, prompts or assets were copied from either, and nothing
comes from any other company's apps.

## Turning it on

The pointer-click button in a bot's chat header (desktop app only, not on a
paired remote page). The bot must work on **This computer**; otherwise the
button explains that and stays off. One session runs at a time: starting
Atomic Live for another bot ends the first.

While it is on:

- A HUD sits at the top of the screen: Chibi's animated mark in a frosted,
  scalloped aura floating over a compact frosted pill with the live status
  (Listening, Hearing you, Thinking, Paused, Muted or Mic off) and a round
  Stop button. The mark floats gently and breathes while listening, pulses
  and morphs while it hears you, turns with a shimmer while the bot works,
  and sits still and dimmed when paused or muted; with reduced motion it
  does not move. Hovering the HUD, focusing it, or pressing the status
  opens one frosted card beneath the pill: the bot's name with a small
  `Duplex` / `Local` voice tag (and the `Incognito Shield`
  badge while a protected window is active), `Interrupt` (barge-in) while
  Atomic Live speaks or the bot works, the mic (Mute or Unmute), and Pause
  or Resume; below that, the listening indicator, a text field with a Send
  button; and, under a hairline at the bottom of the same card, the last
  three timed action receipts. The card stays open while the mic needs
  attention, so its notice and Try again show. While the card is closed,
  the pill shows only the status and Stop, plus a small amber shield mark
  while the privacy shield is active. The HUD window fits what it shows,
  so the empty space around it never blocks the screen.
- The mic listens on its own as soon as Atomic Live turns on. Just talk: when
  you stop for about 0.8 seconds, what you said runs. No keyboard, no
  Return key. See "Hands-free voice" below.
- A click-through overlay frames the screen and points where an instant
  command acts.
- **Esc** pauses. **Esc twice** within 0.7 seconds stops. Esc belongs to
  Atomic Live only while the bot may act; a paused session gives Esc back to
  every app once the double-press window passes.
- Moving the mouse or typing outside the HUD while Atomic Live waits for you
  pauses it (the input guard). The bot's own instant input is ignored for a
  short grace window. During the bot's planned turn the bot moves the cursor
  itself, so the yield there is Esc or Pause, which also stop the turn.

## Hands-free voice

src/lib/atomic-live-voice.ts drives the mic; it uses Atomic's own on-device
speech helper (electron/speech.mjs, Apple Speech on a Mac), the same one
voice calls use, so there is nothing extra to set up or pay for.

- **Listening.** The mic starts when Atomic Live turns on and listens while
  Atomic Live waits for you or the bot works, so "stop" or "wait" always
  reaches it. The HUD shows the words as they are heard, in the text field.
- **End of a turn.** The helper's silence endpointer is the voice activity
  detection: about 0.8 seconds of quiet after speech ends the turn
  (ATOMIC_LIVE_ENDPOINT_MS; voice calls use 1.5 seconds because people talk
  longer there). The turn goes to POST /api/atomic-live/utterance at once, the
  HUD shows it while it runs, and the mic opens again for the next one.
- **What is dropped.** Silence, noise and filler-only turns ("um") are
  never sent. The same words again within 1.2 seconds are the recognizer
  repeating itself and are sent once.
- **Pause, mute and stop.** Pause (the button, Esc, saying "wait" or
  "pause", or taking over with the mouse) turns the mic off; Resume turns
  it back on. Mute keeps Atomic Live on with the mic off, for typing. Stop ends
  both.
- **Other voice features win.** A voice call or composer dictation that
  takes the mic mutes Atomic Live's mic; Unmute takes it back. Speech sessions
  carry an owner tag ("atomic-live"), so their words never reach Atomic Live.
- **When voice cannot run.** Without Microphone or Speech Recognition
  access the HUD says so, offers Try again, and keeps the text field. On a
  computer without the speech helper (Windows today) the HUD says voice is
  not available and works by typing.

## How a request is handled

1. The renderer (src/lib/atomic-live.ts) posts what the person said or typed to
   POST /api/atomic-live/utterance.
2. The fast decider (server/atomic-live/decider.ts) is code, not a model
   (repo lock 2026-10-07): session controls ("stop", "wait", "resume"), the
   instant command grammar (server/atomic-live/instant-commands.ts) and the
   safety rules (server/atomic-live/deny-rules.ts). Spoken lead-ins and
   fillers ("all right", "okay", "um", "go ahead and", "can you") are
   dropped first, so "All right, open up Calendar." is the instant "open
   Calendar".
3. Instant commands (scroll, page up or down, tabs, back, reload, copy,
   paste, undo, save, find on page, press a chord, type text, open an app on
   a Mac with "open", "open up", "launch", "switch to" or "go to") run at
   once through Cua Driver (server/atomic-live/executor.ts), using
   the same input mapping as the phone's remote control. Between steps the
   executor waits for the screen to change, capped at 0.9 seconds.
4. Anything else is a plan: the person's words plus a short Atomic Live note go
   to the bot as a normal chat message. The bot's class (Plata, Reposado and
   the rest), its accounts and the silent quota fallback apply exactly as
   for any turn. The bot acts with its usual computer tools.

## Safety

- The safety rules run twice: on what the person asks (before an instant
  command or a plan), and on every computer tool call any bot makes on This
  computer (server/atomic-live/tool-policy.ts through the stdio bridge's policy
  hook in server/mcp-bridge.ts, wired in server/local-computer-proxy.ts).
  That second check applies to every turn, Atomic Live or not.
- Deny rules (never run): piping a download into a shell, running a
  download's output, PowerShell download-and-run or encoded commands,
  decode-and-run, deleting the disk or home folder, wiping a Windows drive,
  erasing a disk, fork bombs, chmod on the root, reading or sending key and
  password files, dumping the keychain, turning off built-in protection.
- Confirm rules (the bot is told to ask the person): administrator rights,
  shutdown, recursive delete, git history rewrites, dropping a database,
  force-quitting apps, changing what starts automatically, and chords that
  delete for good (empty Trash, delete immediately, Shift+Delete).
- Text is normalized before matching: width variants, hidden and direction
  characters, quotes, backslash escapes and IFS tricks.
- Pause takes a control lease (server/computer-control.ts), so the bot's
  computer tool calls are refused until Resume. Resume releases only
  Atomic Live's own lease, never the person's Take control.
- Cua Driver children never receive keys or tokens:
  credentialFreeEnv() in server/child-env.ts drops every *_API_KEY,
  *_TOKEN, *_SECRET, *_PASSWORD and similar name.
- Only the desktop app or a paired client's session can use /api/atomic-live;
  a bot's capability token gets 403.

## Privacy

- Nothing the person types or says is logged or stored. The session keeps
  only the label of the last instant command ("Scrolled down") and counts.
  Heard words go from the renderer to the HUD for display and to the
  server once; speech is recognized on this computer by Apple Speech.
- The change gate (electron/atomic-live-frames.mjs) reads a 64 by 40 thumbnail
  into a 16 by 10 brightness grid in the main process and reports only "the
  screen changed". No frame leaves the computer or touches disk.
- The HUD and overlay windows run sandboxed with context isolation and a
  strict content security policy (script-src 'self', no inline script:
  their scripts are atomic-live-hud.js and atomic-live-overlay.js); the HUD's
  channel is accepted only from the HUD window itself.

## Platforms

macOS and Windows use the bundled Cua Driver. On Linux, host control stays
off while the input-safety blocker in issue #345 is open, so Atomic Live's
instant commands answer "Computer use is not ready" and the HUD says so.

## Files

- server/atomic-live/: deny-rules, tool-policy, instant-commands, decider,
  executor, session (tests beside each).
- server/routes/atomic-live.ts: GET /api/atomic-live and POST start, stop, pause,
  resume, human-input, screen-changed, utterance.
- electron/atomic-live-controller.mjs (HUD, overlay, Esc, guard, sampler),
  atomic-live-guard.mjs, atomic-live-frames.mjs, atomic-live-preload.cjs,
  atomic-live-hud.html and .js, atomic-live-overlay.html and .js, atomic-live.mjs
  (wired from registerCuaIpc in electron/cua.mjs).
- src/lib/atomic-live.ts (driver), src/lib/atomic-live-voice.ts (hands-free voice)
  and src/components/AtomicLiveButton.tsx.

## Privacy shield, capture protection, and action receipts

- **Capture protection (on by default):** Atomic Live enables OS content
  protection (`setContentProtection(true)`) on both its HUD pill and pointing
  overlay so screen recordings and screenshots do not capture the HUD or
  dictated text. Set `ATOMIC_LIVE_ALLOW_CAPTURE=1` to include the HUD when
  intentionally recording a demo.
- **Incognito Shield (on by default):** Before
  sampling a frame or running desktop actions, Atomic Live checks visible
  window titles for private browser windows
  (Incognito, InPrivate, Private Browsing, Tor Browser). When detected, frame
  capture is skipped, the session pauses with a computer-control hold, the HUD
  displays a shield badge, and utterances are refused until the protected
  window is no longer active. `POST /api/atomic-live/shield` can toggle
  `incognitoShield`. Password-manager windows do not shield Atomic Live: a
  vault stays open while working, so it must never pause Live.
- **Prompt-injection detection & secret redaction:** `server/atomic-live/privacy-guard.ts`
  screens untrusted text for prompt-injection patterns and redacts tokens,
  private keys, passwords, OTPs, and payment card numbers before text enters
  receipts or HUD details.
- **Timed action receipts:** `AtomicLiveSnapshot.receipts` keeps the last 12
  redacted receipts with kind, outcome, and `durationMs`, and the HUD shows
  instant step latency (e.g. `Scrolled down · 18 ms`).

## Hover-Inspired Floating HUD, Visual Click-Targeting & Full-Duplex Voice

- **Floating HUD Overhaul (`electron/atomic-live-hud.html`, `electron/atomic-live-hud.js`, `electron/atomic-live-controller.mjs`):** Originally a dark pill with a reactive live audio orb (listening, hearing, speaking, working, paused, shielded); the HUD is now the Chibi emblem design above, which keeps its `Duplex` / `Local` voice mode badge, one-click `Interrupt` (barge-in) button, compact `Incognito Shield` pill, and inline timed action receipts (last 3 redacted actions with millisecond latency), with `setContentProtection(true)` enabled by default.
- **Fast Visual Click-Targeting Fallback (`server/atomic-live/visual-target.ts`):** When deterministic `<1 ms` instant commands (`decider.ts`) do not match a click/select/tap utterance, Atomic Live evaluates visible UI controls through a Hover Decision-2-inspired five-check guard (target match, destructive risk, prompt injection, previous-step verification, clarity) with a local deterministic default and a swappable `createGeminiDecision2Judge` adapter when `GEMINI_API_KEY` / `GOOGLE_API_KEY` is configured. Strictly gated by the Incognito shield and `deny-rules.ts`; ambiguous or destructive clicks escalate to the active Atomic bot asynchronously.
- **Swappable Full-Duplex Two-Way Voice (`src/lib/duplex-voice.ts`, `src/lib/gemini-live-voice.ts`, `ios/Sources/CompanionCore/GeminiLive.swift`, `ios/App/GeminiLiveDuplexClient.swift`):** Desktop and iOS → remote Atomic use `DuplexVoiceAdapter` with Gemini Live Duplex 1 (`gemini-live-duplex-1`) WebRTC audio + barge-in and async `delegate_to_bot` / `control_voice_session` calls through `/api/gemini-live/*` (allowlisted for paired phones in `companion/src/routes.ts`), falling back to on-device speech / ElevenLabs when offline or unconfigured. The swappable adapter interface is ready for Fish Audio Live 3 later without refactoring.
