<!-- spec-to-ship: plan -->
# Plan: Watch-Along

Revision 1, Oct 7, 2026 (ET). Written in read-only mode against `Dev_Erick` at `ef6ea46f`.
Each task is a thin vertical slice that leaves the app working. Later revisions get a new
section. This one is not overwritten while it is in progress.

## Goal

Build Watch-Along as specified in `spec.md`: paste a YouTube link, watch it in Atomic with a bot
commenting live on timestamped windows, pause and ask about the current frame, and get a summary
saved to Nexus. M0 proves the risky parts first (player in the signed build, frame grab,
transcript sources, on-device speech speed). The MVP follows only after Erick has read the M0
results.

## Source spec

- `docs/chibitek/watch-along/spec.md` (approved by Erick for spec and M0 on Oct 7, 2026, with the
  twelve decisions recorded under "Open questions").
- M0 results: `docs/chibitek/watch-along/m0-spike.md`.
- House rules: the code-first LOCK (every runtime model call has a one-line reason in its PR),
  Spec to Ship (`docs/chibitek/spec-to-ship.md`), the copy gate (`docs/chibitek/anti-slop.md`).

## Dependency graph

```
M0  Task 1 spec + plan + spike doc
    Task 2 transcript provider registry + public page provider (code, tests)
    Task 3 spike: player in the signed build, error 153, frame grab
    Task 4 spike: public transcript fetch
    Task 5 spike: on-device speech speed at 1x and 2x
        |
        v  (Erick reads M0 results; PR #208 model registry merged)
MVP Task 6 URL parsing + watch thread kind
    Task 7 player view + IFrame wrapper + IPC (watch:captureFrame) --- needs 3
    Task 8 transcript wiring: registry + kill switch inputs + on-device provider --- needs 2, 5
    Task 9 windows, novelty skip, detectors (code) --- needs 8
    Task 10 budget + usage ledger + PHI/PII refusal + HIPAA path --- needs 6
    Task 11 can-read-images flag in the model registry --- needs PR #208
    Task 12 live commentary (model: watch-live) --- needs 9, 10
    Task 13 pause and ask (model with images) --- needs 7, 10, 11
    Task 14 summary + Nexus outbox write (model: watch-summary) --- needs 12
    Task 15 entry points, Learner lens, read-aloud setting (off), Chibitek sign-in gate --- needs 7
    Task 16 user doc + copy gate + release through the internal ring --- needs all above
```

## Tasks

### Task 1: Spec, plan and spike doc in the repo

- Files: `docs/chibitek/watch-along/spec.md`, `plan.md`, `m0-spike.md`,
  `server/anti-slop/copy-gate.ts` (adds the folder to the default copy gate).
- Acceptance: the spec carries Erick's twelve decisions. The folder passes the copy gate in strict
  mode. The spec and plan pass `pnpm spec:check`.
- Verify: `pnpm spec:check docs/chibitek/watch-along/spec.md docs/chibitek/watch-along/plan.md`
  and `pnpm copy:check --strict`.

### Task 2: Transcript provider registry with per-source kill switches

- Files: `server/watch-along/transcript-sources.ts`, `server/watch-along/youtube-public-transcript.ts`
  and their tests.
- Acceptance: providers run in the decided order (official captions, public transcript page,
  on-device speech, pasted). Any `false` from Settings, a managed preference or the remote flag
  turns a source off, and off wins. The switch is read before each provider. HIPAA mode skips
  network sources. The public page is on by default only for Chibitek-signed-in people. The
  Android app client path inside the public provider has its own switch (`allowAppClient`), off
  unless set. No model calls.
- Verify: `pnpm vitest run server/watch-along`.

### Task 3: Spike, player and frame grab in the signed build

- Files: `scripts/spikes/watch-along/player-spike.mjs` (measurement only, not shipped).
- Acceptance: on a copy of the signed Atomic build, the IFrame player embedded in Atomic's own
  renderer page reaches the playing state with no `onError`, no error 153 text in the player
  frame, and the no-referrer control shows whether error 153 is detectable. `capturePage` of the
  player rectangle returns a non-blank frame that changes between grabs, with timings.
- Verify: `node scripts/spikes/watch-along/player-spike.mjs <Atomic.app copy> <outDir>`. Results
  in `m0-spike.md`.

### Task 4: Spike, public transcript fetch

- Files: `scripts/spikes/watch-along/transcript-probe.ts`.
- Acceptance: timings and segment counts for at least four public videos, per path tried, from a
  home connection and from a cloud server address.
- Verify: `node --experimental-strip-types scripts/spikes/watch-along/transcript-probe.ts [--app-client] <ids>`.

### Task 5: Spike, on-device speech at 1x and 2x

- Files: `scripts/spikes/watch-along/speech-bench.swift`, `wer.py`, `speech-reference.txt`.
- Acceptance: real-time factor, live lag and word error rate for the 1x file and its 2x
  time-stretched copy, with the engine and hardware named.
- Verify: build and run the bench as described in its header. Results in `m0-spike.md`.

### Task 6: URL parsing and the watch thread kind

- Files: `src/lib/youtube-url.ts` and test, `shared/watch-along.ts`, thread `kind: "watch"`.
- Acceptance: every URL shape in success criterion 1 resolves to the right id and start time.
  Anything else is refused with one sentence.
- Verify: `pnpm vitest run src/lib/youtube-url.test.ts`.

### Task 7: Player view, IFrame wrapper and frame IPC

- Files: `src/components/watch/WatchAlongView.tsx`, `WatchPlayer.tsx`, `src/lib/youtube-iframe.ts`,
  `electron/watch-capture.mjs`, `electron/preload.cjs` (one `localOnly` call: `watch:captureFrame`).
- Acceptance: the three-panel view plays a video in the signed build with no player error.
  `watch:captureFrame` returns the player rectangle as a 768 px JPEG. A YouTube child frame
  calling the IPC is refused (acceptance test A16).
- Verify: Electron end-to-end test with the stub IFrame page. `electron/local-origin.node-test.mjs`.

### Task 8: Transcript wiring

- Files: `server/watch-along/session.ts`, settings and managed preference keys for the kill
  switches, the on-device provider (app audio to the dictation engine), remote flag read.
- Acceptance: a session picks its transcript through the registry and shows which source it
  used. Turning `publicTranscript` off stops requests to the page on the next session (A4b).
- Verify: integration test with fake providers. Network log check for A4b.

### Task 9: Windows, novelty skip and detectors

- Files: `server/watch-along/windows.ts`, `novelty.ts`, `detect.ts` and tests.
- Acceptance: 20 to 30 s windows by video time at 0.5x to 2x. Skips on low novelty. Detectors
  for repos, URLs, commands, CVEs, products and number claims, one chip per item (A6).
- Verify: `pnpm vitest run server/watch-along`.

### Task 10: Budget, ledger, refusal and HIPAA

- Files: `server/watch-along/budget.ts`, usage ledger rows, refusal check reuse, HIPAA branch.
- Acceptance: defaults of 60 live calls, 20 frames and one summary with a warning at 80 percent.
  Calls stop at the cap (A8). A question with PHI or PII is refused before any call (A9);
  HIPAA mode sends nothing off the Mac (A10).
- Verify: unit tests plus the A8 to A10 integration tests.

### Task 11: can-read-images flag in the model registry

- Files: the shared model registry from PR #208 (`shared/frontier-model-defaults.ts` on that
  branch) and its generated platform copies, plus tests. Starts only after PR #208 merges.
- Acceptance: each registry entry says whether the model accepts images, with the source cited
  as for the model ids. Pause and ask only picks entries with the flag set.
- Verify: the registry tests from PR #208 plus a new flag test.

### Task 12: Live commentary

- Files: `server/watch-along/prompts.ts` (Learner lens first), `claims.ts`, event stream route.
- Acceptance: one comment per window with something new, timestamped, click to seek. Output
  validated in code before it is shown. PR reason for the model call: judging what a spoken
  passage means for the viewer needs language reasoning that rules cannot do.
- Verify: integration test with a fake engine and a recorded transcript fixture.

### Task 13: Pause and ask

- Files: `server/watch-along/frames.ts`, composer wiring.
- Acceptance: typing pauses within half a second. One 768 px frame plus the recent transcript go
  to an image-capable model. The video resumes when the answer lands (A5). PR reason: answering a
  free-form question about what is on screen needs a model that reads images.
- Verify: Electron end-to-end test with the stub page and a fake engine.

### Task 14: Summary and Nexus

- Files: `server/watch-along/summary.ts`, `nexus.ts`.
- Acceptance: one summary on a Mezcal model at medium effort, saved to Nexus once with the video
  id, title and timestamps (A7). Only the decided parts go to Nexus. PR reason: synthesis over a
  whole session needs a model.
- Verify: integration test asserting one outbox record.

### Task 15: Entry points, lens, settings and access

- Files: sidebar compose menu, command palette, Settings (read-aloud off by default, kill switch
  toggle, budget), Chibitek sign-in gate.
- Acceptance: only Chibitek-signed-in people see Watch-Along. Read-aloud starts off. The Learner
  lens is the default.
- Verify: component tests and a manual run on the signed build.

### Task 16: User doc and release

- Files: `docs/chibitek/watch-along.md`, copy gate list.
- Acceptance: the doc passes the copy gate. The build ships through `pnpm release:mac` signed,
  notarized, stapled and published to the update feed, then the first-hour checks run.
- Verify: `pnpm copy:check --strict`, `spctl -a -vv` and `stapler validate` on the feed build.

## Checkpoints

- After Task 5: Erick reads the M0 results (`m0-spike.md`) before any MVP task starts.
- After Task 8: the transcript path is shown working with the kill switch flipped both ways.
- After Task 14: five-axis review and the GO/NO-GO record before the internal ring release.

## Risks

- The public transcript page is unofficial. In M0 the page's own transcript panel call and its
  caption track both came back empty for a plain HTTP client, and only the Android app client
  path returned text. That path can break without notice and carries the most terms risk, so it
  has its own switch, off unless set, and legal review comes before anyone outside Chibitek
  staff gets it. On-device speech is the fallback in every case.
- Embed rules can change (error 153). The spike checks the signed build. Telemetry counts player
  error codes. The referrer fallback stays ready.
- On-device speech at 2x. Measured in M0. If accuracy drops, widen windows or suggest 1.5x.
- The model registry (PR #208) is not merged yet. Task 11 waits for it. Nothing else in M0 needs it.
- Cost creep. Budgets and novelty skip are code and land before the first model call (Task 10
  before Task 12).

## Revision 2, Oct 13, 2026 (ET)

Spec decision 13 (Erick, Oct 13, 2026) changes one line of Task 2: the Android app client path
(`allowAppClient`) is no longer off unless set. It is on for Chibitek-signed-in people only,
the same gate as the `publicTranscript` default, until legal review, and off for everyone else.
Settings, the managed preference and the remote flag can each still turn it off; off wins.

Task 8 as built:

- `server/watch-along/kill-switches.ts`: the three inputs. Settings is `watchAlong` in
  `config.json`, the managed preferences are `WatchAlongPublicTranscript` and
  `WatchAlongAppClient`, and the remote flag is `flags/watch-along.json` next to the update
  feed. The remote flag can only turn a switch off. It is cached for five minutes and fetched
  at the start of a session that could use the public page.
- `server/watch-along/session.ts`: picks the transcript through the registry, reads every input
  before each provider and again just before the app client path, skips network sources in
  HIPAA mode, and keeps counts only.
- `server/routes/watch-along.ts`: creating a watch thread, starting its transcript, and the
  Administrator's switches.

Still open after Task 8:

- The on-device provider (spec "Transcript sources", item 3). It needs app audio capture from
  the player (`watch:audioStart` and `watch:audioStop` in `electron/watch-capture.mjs`), a feed
  into the dictation engines, the macOS system audio permission and its wording, and a live
  provider that streams segments instead of returning them all at once. None of it is built.
- The owned captions and pasted transcript providers.
- Which sign-in counts as "Chibitek-signed-in". The code reads the Stiki session
  (`server/stiki-session.ts`); Stiki sign-in for Atomic is paused, so today nobody is signed in
  and both defaults are off for everyone until it ships.
- Publishing `flags/watch-along.json` is a release step for Engineering; until then the remote
  layer has no opinion.

## Revision 3, Oct 13, 2026 (ET)

The on-device provider from Task 8, as built:

- `native/AtomicDictation` gains a `--watch-audio` mode (`WatchAudio.swift`). It taps the sound
  of Atomic's own processes with a Core Audio process tap (macOS 14.2 and later), never the
  microphone, and feeds it to the same engines dictation uses: Apple `SpeechAnalyzer` on macOS 26
  when its model is installed, otherwise Parakeet when downloaded. It never downloads a model
  itself. Each final phrase is printed with the wall-clock time it was heard. Audio stays in
  memory.
- macOS asks once for its system audio permission (Screen & System Audio Recording), in Atomic
  Dictation's name, worded by `NSAudioCaptureUsageDescription`. Before the first listen the
  watch view explains it in one note with a "Start listening" button. When the tap hears only
  silence for 20 seconds of playing video, which is what macOS gives when the permission is
  refused, the view says so and offers System Settings and "Try again".
- `electron/watch-audio.mjs` starts the helper through LaunchServices, reads its output from a
  named pipe (no transcript file on disk) and forwards events to the page. `watch:audioStart`,
  `watch:audioStop`, `watch:audioSupport` and `watch:audioOpenPrivacy` are behind `localOnly`
  and answer only the top-level frame.
- The renderer (`src/components/watch/watch-transcript.ts`) starts the transcript when a watch
  thread opens, telling the server whether this computer can hear the player. It maps each
  phrase to a second of video through a player timeline sampled four times a second, which
  follows seeks, pauses and speed, and sends the text to `POST /api/watch-along/live-transcript`.
- The server registry accepts a live provider with no segments yet. Segments are validated,
  kept in memory in video order, and replace a stretch heard again after seeking back. The new
  kill switch `onDeviceSpeech` has the same three layers (Settings, the managed preference
  `WatchAlongOnDeviceSpeech`, the remote flag) and is on by default. When it goes off
  mid-session the server answers 409 and the desktop stops listening.
- Where it cannot run: Intel Macs (Atomic Dictation ships in the Apple silicon app only), macOS
  before 14.2, Windows until its local engine ships (decision 8), and a browser. The session then
  runs in metadata mode with the sentence from source 5. With no model downloaded the view says
  so and opens Settings, Dictation.

Still open: a run of the signed build on a real Mac to confirm the permission prompt, that the
tap hears the YouTube player through Chromium's audio service process, and the timestamps
against the player. The owned captions and pasted transcript providers are still not built.

Task 15, as built:

- Who counts as "Chibitek-signed-in" (decided by the lead on Oct 13, 2026, for Erick to
  confirm): this computer is enrolled in Chibitek's organization, or a verified Stiki session
  belongs to a Chibitek account. The enrollment is the verified identity the Electron parent
  hands the server over its private port, the same one Nexus writes as: an https Admin portal,
  an organization named Chibitek, and a desktop policy, when there is one, from the same
  organization. A client organization's enrollment or Stiki account does not count, a typed
  email never counts, and anything missing answers no (`server/watch-along/access.ts`). It
  decides the `publicTranscript` and `allowAppClient` defaults and whether Watch-Along is shown.
- Entry points, shown only with that access: a composer whose draft is one YouTube video link
  offers "Watch along", the sidebar's compose menu has "Watch a video", and the command palette
  offers it for "watch", "video" or "youtube" and opens a pasted link straight away.
- Settings > General > Watch-Along: the three switches (`publicTranscript`, `allowAppClient`,
  `onDeviceSpeech`). Everyone with access sees them, an Administrator changes them, and a
  switch the MDM profile sets shows "Managed by your organization".
- The Learner lens is the default and the only lens until v2; the view names it under the
  player. Read-aloud is left to the commentary task, which owns what is read.
- iOS: a watch thread opens as a chat with the official embedded player in a web view above
  it, full width in portrait. Typing pauses it, and while the keyboard is up it shrinks to a
  strip. Comments and answers are the thread's messages from the paired Mac.
