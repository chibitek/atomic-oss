# Atomic Dictation (system-wide dictation: macOS, Windows, iPhone and iPad)

Talk instead of typing in any Mac app. Phase 1 of
[`system-dictation-plan.md`](system-dictation-plan.md), built as the plan
recommends and as Erick decided in its section 6 (all "as recommended",
2026-10-02). Command mode ("Chibi, ...") is phase 2: only its hooks exist.

## What a person does

1. Settings > General > Dictation > **Dictate in any app**: on.
2. Allow the **Microphone** and **Accessibility** when Settings asks (each
   with a plain sentence about why). **Input Monitoring** is asked only when
   they choose "hold Right Option". Each permission row shows its state
   (allowed, not asked, not allowed), an Allow button that triggers macOS's
   own prompt, and **Open System Settings**, which deep-links to that exact
   privacy pane (`x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone`,
   `Privacy_Accessibility`, `Privacy_ListenEvent`). Until a permission is
   given, the status line names it and dictation degrades instead of failing:
   without Accessibility the words go on the clipboard; without Input
   Monitoring only the key-chord shortcut works.
3. In any app: press **Command+D**, talk, press it again. Or hold
   Right Option while talking, if chosen. **Esc** cancels while it listens.
4. Text is typed as they talk (phase 1.1, chunked dictation): each sentence
   or phrase lands where the cursor is when they finish it or pause. The
   words still being recognized show in a small bubble next to the caret and
   are never typed until final. Cmd+Z removes the last sentence.

Every failure shows one plain sentence in that panel and in Settings (no
microphone, no Accessibility, password field, app switched off, model not
downloaded, engine stopped). Nothing is ever silently dropped: when the text
cannot be typed it is left on the clipboard and the panel says so.

## How it is built

```
Atomic.app/Contents/Resources/Atomic Dictation.app   (Swift, LSUIElement, arm64)
  native/AtomicDictation   hotkey (Carbon chord or Right Option event tap),
                           AVAudioEngine mic, speech engine, HUD, typing
  native/DictationCore     pure rules + tests: cleanup, fail-closed checks,
                           take state machine, insertion plan, bridge protocol
        ▲  Unix socket in Atomic's data folder (run/, 0700), token file 0600
        ▼
electron/dictation.mjs     settings (dictation.json), launches the helper
                           through LaunchServices, answers it
electron/dictation-settings.mjs   pure settings and shortcut rules
        ▼  desktop owner capability
server/routes/dictation.ts POST /api/dictation/cleanup, GET/PUT /api/hipaa
server/dictation.ts        auto-correct prompt and the fail-closed check
server/hipaa.ts            workspace HIPAA mode (MDM, environment, switch)
src/components/DictationSettings.tsx   Settings > General > Dictation
```

- **Identity.** The helper has its own bundle id,
  `com.chibitek.atomic.dictation`, so macOS attributes Microphone,
  Accessibility and Input Monitoring to it (the `speech.mjs` lesson: a loose
  binary gets killed by TCC). Atomic launches it with `open -g`, never a
  direct spawn. Its bundle id and Chibitek's team id (supplied through `APPLE_TEAM_ID`) must
  never change, or every person has to allow Accessibility again.
- **Lifetime.** Atomic starts it when dictation is on and tells it to quit
  when dictation is turned off or Atomic quits. If Atomic disappears, the
  helper quits after a minute. It is not a login item in phase 1.
- **Shortcut.** Default **Command+D** (`Mod+D`, since 2026-10-07; before
  that Control+Option+Space) through `RegisterEventHotKey` (no permission).
  It is the same chord as the in-app dictation shortcut
  (`src/lib/dictation-shortcut.ts`, same token format), so Command+D
  dictates everywhere, Atomic included; while the helper is off, Atomic's own
  message box still answers it. A saved Control+Option+Space that the person
  never picked moves to Command+D (`shortcutChosen` in `dictation.json`
  records a deliberate choice, which is kept). Any chord with Command,
  Control or Option can be recorded in Settings. "Hold Right Option" uses a
  listen-only event tap and needs Input Monitoring. Esc is registered only
  while a take runs.
- **Shortcut conflicts.** Three kinds, each surfaced differently:
  1. *macOS's own chords and everyday Command chords* (Command+Space,
     Command+C/V/X/Z/A/Q/W/S, screenshot chords and so on, `RESERVED` in
     `electron/dictation-settings.mjs`) are refused when recorded, with a
     plain sentence under the shortcut.
  2. *A chord another app registered system-wide* makes
     `RegisterEventHotKey` fail with `eventHotKeyExistsErr`; the helper
     reports `hotkey.error = "taken"` and Settings says "Another app already
     uses this shortcut. Pick a different one below." Any other failure is
     `failed-<status>` and reads "macOS did not accept this shortcut".
     Nothing is retried silently; the person picks another chord.
  3. *A chord apps only use in their own menus* registers fine and wins over
     those menus while dictation is on. Command+D is Bookmark in Safari,
     Chrome, Firefox, Edge and Arc, Duplicate in Finder and Figma, Fill Down
     in Excel and Numbers and Font in Word. Settings lists these
     (`knownConflicts`) under the shortcut, each with a switch: turning an
     app off adds it to `disabledApps`, and the helper then lets go of the
     chord whenever that app is in front (`DictationCore`
     `HotkeyPassThrough`), so the app's own Command+D works there again.
     A take that is already running keeps its stop key. The status line says
     "Paused here" while it is let go.
- **Windows.** Windows has no system-wide dictation helper yet (phase 3 of
  the plan); the in-app dictation shortcut there is Ctrl+D (`Mod+D`).
- **One take at a time** (`DictationCore/TakeSession.swift`): presses within
  250 ms are ignored, a press while the last take finishes is ignored with
  "Still typing the last one", takes under 0.3 s are discarded quietly. This
  is Mabel PR #29's double-press race, fixed by construction.
- **Speech engines, all on this Mac.**
  - macOS 26+: Apple `SpeechAnalyzer` with `SpeechTranscriber`
    (volatile results for live text), or `DictationTranscriber` with
    `contextualStrings` when the person has a word list. macOS downloads
    Apple's model by itself; the helper requests it on first start.
  - macOS 14 and 15 (and anyone who picks it): Parakeet TDT v3 through
    FluidAudio 0.15.6, Mabel's engine. One warm session for the helper's life
    (Mabel PR #30: a new manager per take made take 2+ empty), loaded at
    start. Audio is cut into 5 to 20 s chunks at pauses, each decoded on its
    own with no carried-over text (Mabel PR #37), so text appears while
    talking and long takes never turn into word salad. A one-time download
    of about 500 MB from Hugging Face, started from Settings.
  - Every chunk passes `TranscriptIntegrity`: silence hallucinations ("thanks
    for watching"), low confidence and repetition loops are dropped.
  - Audio that arrives while an engine warms up is held and replayed, so the
    first words are never cut off. The microphone is on only during a take.
- **Cleanup.** Always, in the helper, with no model: fillers, spoken
  punctuation ("comma", "new line", "new paragraph", "period" at an end),
  "scratch that", "Tuesday, no, Wednesday", the word list's spellings,
  capitalization. Then, when auto-correct is on, Atomic's server asks
  **Apple Intelligence on this Mac** through the existing signed
  `Atomic Intelligence.app` helper. Only with the person's opt-in, and never
  in HIPAA mode, a ready **subscription** engine from the Routine ladder is
  tried when Apple Intelligence is not available; never an API key. Both the
  server and the helper check the answer fail-closed (no reasoning or
  preamble, length within 20 percent, no new numbers or names, most words
  kept); otherwise the plain text is typed. Waiting is capped at 2.5 s.
- **Typing** (`Inserter.swift`): the Accessibility API first (set the
  focused element's selected text, then read the value back to prove it
  landed), else a paste: the whole clipboard is saved, our text goes on it
  marked transient and concealed so clipboard managers skip it, Cmd+V is
  posted with CGEvent once the shortcut's own keys are released (no
  AppleScript, no Automation prompt), and the clipboard is put back unless
  something else wrote to it. Electron apps, browsers, terminals and Office
  get the paste straight away. Password fields and secure input are refused.
- **Privacy.** Transcripts are never written to disk or logged by the
  helper, Atomic main or the server. Atomic remembers only which apps were
  dictated into (for the per-app switches) and the last error code.

## Chunked dictation (phase 1.1)

Approved by Erick Grau after phase 1 shipped: text is committed per sentence
or phrase instead of once per take (`DictationCore/Chunking.swift`).

- **Boundaries** (`ChunkSegmenter`): a finished sentence (the engine's
  finalized text ends with `.`, `?` or `!`) is typed at once; a phrase without
  one is typed after about 1.2 s of silence; talking without a pause forces a
  chunk at about 18 s (Apple: `SpeechAnalyzer.finalize(through:)`; Parakeet:
  the planner's buffer is cut). Silence comes from an energy VAD on the
  microphone (`EnergyVAD`, adapts to the room). Apple's finalized results
  come at its own pauses; Parakeet decodes VAD-bounded phrases (silence
  0.6 s, 1 to 18 s long) with a preview decode about once a second for the
  bubble. FluidAudio's Silero VAD and streaming manager are not used: they
  need another model download, and the energy VAD meets the 1 s pause rule.
- **Bubble** (`BubbleModel`, `HUD.anchor`): pending plus volatile words, last
  ~90 characters, placed under the caret (`kAXBoundsForRangeParameterizedAttribute`),
  else bottom center. Committed text never appears there.
- **Per chunk:** deterministic cleanup, the "Chibi," split (phase 2 hook, off),
  then auto-correct with the last one or two typed chunks as read-only context
  (`POST /api/dictation/cleanup` `context`; the prompt says not to repeat or
  change it, and any echo is cut on both sides before the fail-closed check).
  A chunk that continues a sentence starts lower case (`ChunkJoiner`).
  Chunks are typed strictly in order through one queue.
- **Never rewritten:** `ChunkLedger` is append-only. Nothing ever edits a
  typed chunk; undo only removes the last one.
- **Undo:** Cmd+Z is caught while a take runs and for 30 s after its last
  chunk in the same app. An Accessibility-typed chunk is removed by range only
  if its exact text is still where it was typed; otherwise (a paste, or the
  field changed) the app's own Cmd+Z runs, which undoes exactly one paste.
  Any other Cmd+Z is passed through. "Scratch that" on its own does the same.
- **App change:** `FocusGuard` pauses typing when another app comes to the
  front; the bubble says so. Chunks heard meanwhile are held and typed when
  the person comes back; if the take ends first they go to the clipboard
  with a message. Nothing is typed into another app.
- **Check without a microphone:** `atomic-dictation --transcribe-file x.aiff
  --engine apple --chunks` plays a file in real time through the same rules
  and prints each chunk with why it ended.

## HIPAA mode

A workspace-level switch at the top of Settings > General > Dictation. Only an
Administrator (the desktop owner or an admin session) can change it. It is
on when any of these says so, strongest first: the MDM `HipaaMode` key
(`on`/`off`, locks the switch either way, `docs/chibitek/mdm/README.md`),
`ATOMIC_HIPAA_MODE=1` (locks it on), or the switch. A bot marked
`hipaa: true` stays HIPAA on its own. HIPAA on means nothing leaves the Mac:
dictation auto-correct uses Apple Intelligence only, the subscription
opt-in is disabled, Jev answer checks never run, and the panel says
"HIPAA mode: nothing leaves this Mac" while it listens.

## Building and signing

`pnpm build:dictation` (`electron/build-dictation-helper.mjs`) runs
`swift build -c release --arch arm64` in `native/AtomicDictation`, assembles
`dist-native/arm64/Atomic Dictation.app` with the app's version, removes the
build machine's toolchain rpath, refuses any non-system library, and signs
it ad hoc. `pnpm package:mac` runs it; electron-builder copies the bundle
into the arm64 app's Resources and signs it inside-out with Atomic's
Developer ID and hardened runtime, then notarizes and staples with the app.
`pnpm release:mac` sets `ATOMIC_REQUIRE_DICTATION=1` (no Xcode 26 SDK fails
the release), checks the helper is in the arm64 app, and checks its
signature names `com.chibitek.atomic.dictation` and team `configured Apple signing team`.
Third-party notices ship as `licenses/atomic-dictation-THIRD_PARTY_NOTICES.md`.

## Tests

- `swift test --package-path native/DictationCore` (also in CI, macOS job).
- `node --test electron/dictation-settings.node-test.mjs electron/dictation.node-test.mjs`
  (a fake helper on the real socket).
- `vitest run server/dictation.test.ts server/routes/dictation.test.ts src/lib/system-dictation.test.ts electron/managed-prefs.test.mjs`.
- Engines without a microphone: `say -o take.aiff "um hello comma world period"`, then
  `"…/Atomic Dictation.app/Contents/MacOS/atomic-dictation" --transcribe-file take.aiff --engine apple`
  (or `--engine parakeet`) prints the raw and cleaned text as JSON.

## Known limits (phase 1)

- Apple silicon, macOS 14+ only. The Intel app has no system dictation.
- Not a login item: dictation works while Atomic is running.
- Chunks are typed per phrase, never word by word into the app.
- Cmd+Z removes a pasted chunk with the app's own undo; an app that groups
  several pastes into one undo step removes more than one sentence.
- Command+D takes over Bookmark, Duplicate and similar menu shortcuts in
  other apps while dictation is on (see "Shortcut conflicts"); the clash list
  covers common apps only, and any other app can be switched off from the
  apps list once it has been dictated into.
- Control+Option+Space, for people who pick it, is also macOS's "next input
  source" shortcut when a Mac has more than one keyboard language.
- The helper is signed with Atomic's shared helper entitlements
  (`build/entitlements.mac.plist`), like `Atomic Speech.app`, not a minimal set.
- Command mode, per-app styles, streaming insert and the "Replace" offer for a
  late auto-correct are phase 2 and 3 of the plan.

## Windows

Same settings file (`dictation.json` in Atomic's user data), same Settings >
General > Dictation page, same server cleanup route and HIPAA lock as the Mac.
Windows 10 or 11.

### What a person does

1. Settings > General > Dictation > **Dictate in any app**: on.
2. If Windows blocks the microphone, the Microphone card says so and **Open
   Windows Settings** opens `ms-settings:privacy-microphone`. Windows has no
   Accessibility or Input Monitoring permission to ask for.
3. In any app: press **Ctrl+D**, talk, press it again. **Esc** cancels while
   it listens (Esc is only held while listening, never otherwise).
4. Each finished phrase is typed where the cursor is (paste through the
   clipboard, then the clipboard is put back). A small "Listening" panel shows
   at the bottom of the screen; it never takes focus or clicks.

### Why Ctrl+D, and what it collides with

Ctrl+D is the same chord as Command+D on the Mac and as the in-app dictation
chord, so one habit works everywhere. It is not a Windows system shortcut.
It is an app shortcut in some apps, and while dictation is on Atomic takes it
(Windows `RegisterHotKey`, through Electron `globalShortcut`), so Settings
lists the known clashes with a switch per app:

| App | What Ctrl+D does there |
|---|---|
| File Explorer, Outlook | delete |
| Chrome, Edge, Firefox, Brave | bookmark this page |
| Excel | fill down |
| Word | font dialog |
| PowerPoint, Figma | duplicate |
| VS Code | add next match |
| Windows Terminal (shells) | end of input |

Switching an app off is a real pass-through: while that app is in front and
Atomic is not listening, Atomic releases Ctrl+D so the app gets it again.

Rebinding: the Shortcut card records any chord. Refused on Windows: anything
without Ctrl or Alt, the Windows key (Windows owns Win+ chords), Windows and
common editing shortcuts (Alt+F4, Alt+Space, Ctrl+A/C/V/X/Z/Y, Ctrl+S, Ctrl+W,
Ctrl+Space and the rest of `WIN_RESERVED` in `electron/dictation-settings.mjs`),
and **Ctrl+Alt plus a letter or digit**, because on many keyboard layouts
that is AltGr and types a character (Ctrl+Alt with an F-key or Space is fine).
If another program already registered the chord, Windows refuses it and
Settings says "Another app is using this shortcut"; **Ctrl+Shift+D** is the
suggested next choice. "Hold Right Option" is a Mac-only choice and is hidden.

### How it is built

```
resources/atomic-dictation/atomic-dictation.ps1   (packaged by electron-builder)
  powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File ...
  inline C# (Add-Type): System.Speech DictationGrammar (on-device),
  clipboard paste with a synthetic Ctrl+V (keybd_event), password-field check,
  foreground app watcher; newline-delimited JSON on stdin and stdout
resources/atomic-dictation/atomic-dictation-win.exe   (native/AtomicDictationWin, Rust)
  atomic-dictation-win --model <userData>/dictation-models/parakeet-tdt-0.6b-v3-int8
  sherpa-onnx 1.13.8 (static onnxruntime, CPU), Parakeet TDT v3 int8,
  WASAPI microphone through cpal, 5 to 20 s chunks at pauses, integrity gate;
  same speech messages as the script (start/stop/cancel in; hello, status,
  final, ended, error out)
electron/dictation-win.mjs   hotkey, per-app pass-through, phrase queue,
                             cleanup round trip, HUD, state for Settings,
                             picks the engine and routes a take to it
electron/dictation-model-win.mjs   the model manifest and its download
```

- **Parakeet engine (phase 3, 2026-10-16, Erick: "Parakeet via sherpa-onnx,
  Windows first, local-only").** When `atomic-dictation-win.exe` is in the
  build and the model is downloaded, it is started next to the script and
  takes the speech half: start, stop and cancel go to it, and the script
  only types and reports the app in front. Without the model, or if the
  engine fails to load it or exits, the session falls back to System.Speech
  with no prompt (Settings says why). `pickWindowsEngine` is the rule.
- **The model** (`electron/dictation-model-win.mjs`): the sherpa-onnx export
  of NVIDIA Parakeet TDT 0.6B v3, int8, about 670 MB in four files, 25
  European languages with punctuation. Downloaded only from Settings >
  Dictation > Parakeet > Download, from one pinned Hugging Face revision of
  `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, each file checked
  against its SHA-256 (also pinned in `model.rs`; a Rust test fails if the two
  lists disagree) and renamed into place only when it matches. It lives in
  Atomic's data folder, never the install folder. That download is the only
  network use: audio and text never leave the PC, so HIPAA mode allows it.
- **Signing.** electron-builder signs the engine with Trusted Signing like
  every `.exe` in `extraResources`; `windows-build.yml` checks its
  Authenticode signature with Atomic.exe's and starts it once (it must answer
  `model-missing`). `ATOMIC_REQUIRE_DICTATION_WIN=1` there makes a build
  without the engine fail.

- Speech is `System.Speech` (the desktop speech engine built into Windows),
  which runs fully on the PC. The Windows Runtime online recognizer was not
  used because it sends audio to Microsoft. The Engine card lists the
  recognizer languages Windows has installed; with none, it links to
  `ms-settings:speech` to add one.
- Text goes through the clipboard with clipboard history and cloud clipboard
  turned off for that write (`ExcludeClipboardContentFromMonitorProcessing`,
  `CanIncludeInClipboardHistory=0`, `CanUploadToCloudClipboard=0`); the old
  clipboard (text, image or file list) is put back afterwards.
- Password fields (`ES_PASSWORD`) are never typed into and nothing goes on
  the clipboard. If paste fails, the phrase is left on the clipboard and the
  panel says so. Phrases finished while another app is in front wait until
  that app is back, or are left on the clipboard.
- Auto-correct is the same optional `/api/dictation/cleanup` call as on the
  Mac (off with the switch; HIPAA mode means no subscription engines). There
  is no Apple Intelligence on Windows, so with HIPAA on and no local engine,
  auto-correct simply returns the text as heard.

### Known limits (Windows)

- No live bubble of words still being recognized: `System.Speech` gives
  phrases, so text appears per phrase.
- Without the Parakeet model, recognition is the classic Windows desktop
  engine, below Apple's and Parakeet.
- Parakeet runs on the CPU (up to 4 threads); a chunk of 5 to 20 s takes
  roughly a second or two on a recent laptop, so text lands per chunk. No
  DirectML or GPU yet. The word list (vocabulary) is not passed to Parakeet;
  the deterministic cleanup still applies its spellings.
- An `AllSigned` or `RemoteSigned` execution policy set by Group Policy
  (MachinePolicy or UserPolicy) overrides `-ExecutionPolicy Bypass`, and some
  antivirus (AMSI) rules block `Add-Type`. Either stops the helper; Settings
  then shows "Dictation is not available in this build of Atomic for
  Windows". Signing the script with the app's certificate is the fix once
  Trusted Signing is set up (`windows.md`, section 6).
- After a paste the clipboard's text, image or file list is put back;
  other formats (formatted text, HTML) on the clipboard before are lost.
- Not tested on real Windows hardware yet: the unit tests run on Linux and
  the helper's compile check runs on the `windows-latest` CI shard.

### Tests (Windows)

- `vitest run electron/dictation-win.test.mjs electron/dictation-win-parakeet.test.mjs src/lib/system-dictation.test.ts`
  (engine choice, fallback, take routing, the model download).
- `cargo test --no-default-features --manifest-path native/AtomicDictationWin/Cargo.toml`
  (protocol, chunking, integrity, resampling, model manifest). With a model
  folder, `atomic-dictation-win --model <dir> --wav <file>` transcribes a file
  through the same path (the sherpa-onnx test WAVs decode word for word).
  (on Windows it also runs the helper with `-Check`, which compiles the C#).
- `node --test electron/dictation-settings.node-test.mjs` (Windows chord
  rules, the Ctrl+D default and conflicts).

## iPhone and iPad

iOS does not let any app listen for a key or button system-wide, and a
custom keyboard cannot use the microphone (Apple, "Custom Keyboard",
App Extension Programming Guide:
https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/CustomKeyboard.html).
So the closest allowed equivalent is:

- **"Dictate with Atomic"** App Shortcut (`ios/App/QuickDictationView.swift`,
  an App Intent that opens the app). Run it from the **Action Button**
  (iPhone 15 Pro and later), **Control Center** (add a Shortcuts control),
  **Siri** ("Dictate with Atomic") or the Shortcuts app. Atomic opens straight
  to a listening sheet; tap Stop (or Done, or swipe it away) and the text is
  copied, ready to paste into any app.
- With a hardware keyboard on iPad or iPhone, **Command+D** starts and stops
  the composer microphone and the quick sheet, the same chord as the Mac and
  Windows (`QuickDictationRules` in `ios/Sources/CompanionCore/QuickDictation.swift`).
- Speech is Apple's on-device recognizer, the same one the composer uses.

Limits: it cannot type into another app (iOS never lets an app do that), it
always brings Atomic to the front for a moment, and Command+D works only
while Atomic is the app in front.

## Shared local text analysis

The macOS system dictation helper now calls `DeterministicCleaner.process` for
pass one. It reuses the existing cleanup rules and returns cleaned text plus
local word/sentence counts, lexical/repeated phrases and entity candidates.
System dictation still inserts only text; it does not retain or display an
analysis history.
The original `clean` API remains available for callers that need only cleanup.
Optional pass two keeps its existing model choice and privacy settings; analysis
does not add a cloud call. The same analyzer is compiled into the existing
Speech helper's text-only mode for clipboard previews. That mode exits before
requesting microphone/speech access and receives text on standard input, never
on a command line or in a temporary file.

Semantic clipboard actions reuse the existing desktop-only dictation endpoint,
with an explicit action and the same access/HIPAA checks. Summary, normalization,
tone/topics and action extraction are preview operations, not automatic
rewrites of dictated text. Both model cleanup and preview actions have a hard
time limit even if the model ignores cancellation. No code or dependency from
NLP_analyzer is included. The concept is implemented with platform APIs and the
existing Atomic model route.

The new analysis panel is desktop clipboard only. Mobile dictation/composer
behavior and bot access are unchanged; a separate mobile analysis surface is
not included in this change. Validate with
`swift test --package-path native/DictationCore` and
`pnpm exec vitest run server/dictation.test.ts server/text-actions.test.ts`.
