# Watch-Along M0 spike results

Run on Oct 7, 2026 (ET) for the plan's Tasks 3 to 5. Measurement only: no build was handed to
anyone, nothing was published to the update feed, and the signed app bundle was never changed.
Spec: `spec.md`. Plan: `plan.md`.

## Setup

| Item | Value |
|---|---|
| Hardware | MacBook Pro, Apple M5 Max, 18 cores, 128 GB memory |
| macOS | 27.2 (build 26B5086k) |
| Signed build | Atomic 0.1.128 from `/Applications`, copied with `ditto` to a scratch folder. Developer ID Application: Erick Grau (signing team redacted), hardened runtime, `codesign --verify --deep --strict` passes on the copy, `spctl -a -vv` says "Notarized Developer ID", `stapler validate` passes. |
| Electron and Chromium | Electron 43.4.0, Chromium 150.0.7871.224, `app.isPackaged` true |
| How it ran | `scripts/spikes/watch-along/player-spike.mjs` starts the copy as a second, isolated instance (its own `--user-data-dir` and `OMB_DATA_DIR`), opens the Node inspector on its main process, and works inside the real signed app. The instance is killed with SIGKILL at the end, so nothing installs on quit. |
| Test video | `aircAruvnKk` (a public 18 minute explainer with captions) |

## (a) Player in the signed build, with the error 153 check

The IFrame Player API (`https://www.youtube.com/iframe_api`, host `youtube-nocookie.com`) was
embedded into Atomic's own renderer page, origin `http://127.0.0.1:8799`, which is the origin the
shipped app serves its UI from. Times are from the moment the player was added to the page.

| Check | Result |
|---|---|
| IFrame API script loaded | 212 ms |
| `onReady` | 728 ms |
| `onStateChange` playing (state 1) | 1,391 ms (muted autoplay, no click needed) |
| `onError` | none |
| Error 153 text in the player frame | none (player frame text read from the main process) |
| Referrer the player frame saw | `http://127.0.0.1:8799/` |
| `getCurrentTime` 3 s after playing | 3.24 s |
| 2x speed | `setPlaybackRate(2)` fired `onPlaybackRateChange` 2; 3.91 s of video in about 2 s of wall time |
| Speeds offered | 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2 |
| Control: same embed with `referrerpolicy="no-referrer"` | "Video player configuration error. Error 153", as expected |

Result: pass. The packaged, signed app plays the embedded player because its renderer is served
over `http://127.0.0.1` and sends a referrer. The control proves the check can see error 153, and
that the failure mode is a missing referrer (the `file://` case), so the main-process referrer
fallback in the spec stays a fallback and is not needed today. Atomic's
`will-frame-navigate` guard did not block the YouTube frame, and the page has no CSP that blocks
it. The MVP still needs the `localOnly` check for the YouTube child frame (acceptance test A16).

## (b) Frame grab of the player area

`webContents.capturePage(rect)` on the player rectangle (640 x 360 at 24, 24), three grabs one
second apart while the video played, then one full-window grab.

| Grab | Time | Mean / std of pixel brightness | Change from previous grab | PNG | 768 px PNG | 768 px JPEG q80 |
|---|---|---|---|---|---|---|
| 1 | 8.8 ms | 9 / 41 | first | 16 KB | 29 KB | 10.7 KB |
| 2 | 6.0 ms | 15 / 50 | 7.7 | 41 KB | 77 KB | 27.9 KB |
| 3 | 8.7 ms | 15 / 50 | 5.1 | 39 KB | 72 KB | 25.5 KB |
| Full window 1280 x 900 | 13.7 ms | | | | | |

Result: pass. The grabs are real video frames (checked by eye: the explainer's drawing with its
burned-in caption) and they change between grabs. No Screen Recording permission was asked for,
since `capturePage` reads Atomic's own window. The video is mostly black, which is why the mean
brightness is low. A 768 px JPEG of a frame is about 11 to 28 KB, so one pause-and-ask frame is
cheap to send.

## (c) Public transcript fetch

`scripts/spikes/watch-along/transcript-probe.ts` runs the provider code in
`server/watch-along/youtube-public-transcript.ts`. Three paths are tried in order.

1. `transcript-panel`: the "Show transcript" call the watch page makes (`youtubei/v1/get_transcript`).
2. `caption-track`: the caption track URL the watch page lists (`api/timedtext`, `fmt=json3`).
3. `app-player-caption-track`: the player endpoint asked as YouTube's Android app client, then
   its caption track. Behind its own switch (`allowAppClient`), off unless set.

From the MacBook Pro on a home connection:

| Video | Length | Path 1 | Path 2 | Path 3 | Segments / words | Watch page | Transcript call | Total |
|---|---|---|---|---|---|---|---|---|
| `aircAruvnKk` | 18 min | HTTP 400 | 200, empty | 200, text | 286 / 3,357 | 740 ms | 214 ms | 1,056 ms |
| `zjkBMFhNj_g` | 60 min | HTTP 400 | 200, empty | 200, text | 1,704 / 12,151 | 530 ms | 344 ms | 2,643 ms |
| `jNQXAC9IVRw` | 19 s | HTTP 400 | 200, empty | 200, text | 6 / 39 | 419 ms | 150 ms | 630 ms |
| `kCc8FmEb1nY` | 116 min | HTTP 400 | 200, empty | 200, text | 2,955 / 21,030 | 581 ms | 426 ms | 1,070 ms |

With path 3 switched off, all four came back with no transcript (`page-shape`).

From a cloud server (the agent box): the first plain request to the watch page was redirected
to Google's captcha page (HTTP 429, `google.com/sorry`). A later request went through and gave
the same pattern as above: path 1 HTTP 400 ("Precondition check failed"), path 2 empty, path 3
286 segments in 1,301 ms.

Result: partial pass. A full transcript arrives in about 0.6 to 2.6 s, well before the first
comment window closes, but only through path 3. The two paths the web page itself uses now need
something a plain HTTP client does not send (the transcript panel call answers "Precondition
check failed", and the web caption track answers 200 with an empty body; its URL carries an
`exp=xpe` flag that points at a proof-of-origin token). See "Risks found".

Not tried in M0: reading the transcript from inside a real YouTube page loaded in a hidden
Electron window, where the page's own scripts would make the panel call. It avoids impersonating
the Android app, but it loads the full YouTube page and is harder to keep working. It is the
first thing to try if path 3 has to be switched off and Erick still wants the public page.

## (d) On-device transcription speed at 1x and 2x

Engine: Apple `SpeechAnalyzer` with `SpeechTranscriber` (en-US, on-device), the engine Atomic
Dictation uses on macOS 26 and later. Hardware: the M5 Max MacBook Pro above, on macOS 27.2.
Bench: `scripts/spikes/watch-along/speech-bench.swift`, scored with `wer.py` against
`speech-reference.txt`.

Audio: a 209-word talk-style script read by the macOS system voice (`say`), 66.6 s, 48 kHz mono.
The 2x file is the same audio sped up with pitch kept (`ffmpeg atempo=2.0`, 33.3 s), which is
what the player's 2x speed sounds like. Each file ran twice: "batch" (as fast as the engine goes)
and "live" (fed in 100 ms buffers at wall-clock pace, as audio from the player would arrive).
Lag is the wall time from feeding the audio a final result ends on to receiving that result.

| Speed | Mode | Audio | Wall time | Real-time factor | Lag median / p90 / max | First text | WER raw | WER after number formatting |
|---|---|---|---|---|---|---|---|---|
| 1x | batch | 66.6 s | 0.86 s | 0.013 (77 times faster than real time) | | | 7.2% | 1.9% |
| 1x | live | 66.6 s | 66.8 s | 1.00 (kept pace) | 2.8 s / 3.8 s / 3.9 s | 7.8 s | 7.2% | 1.9% |
| 2x | batch | 33.3 s | 0.65 s | 0.019 | | | 12.0% | 7.7% |
| 2x | live | 33.3 s | 33.5 s | 1.01 (kept pace) | 2.4 s / 3.2 s / 3.9 s | 4.0 s | 12.0% | 7.7% |

"WER after number formatting" rewrites the engine's written forms ("71%", "1st", "6") into the
spoken words before scoring, so it counts only recognition errors. Errors at 1x: "idempotency"
heard as "item potency", "stop a run" as "stop Iran". Extra errors at 2x: "boring" as "pouring",
"split" as "spend", "cost per task dropped by about a third" as "cost for test drop 5 out of
third".

Result: pass for speed, with an accuracy cost at 2x. The engine keeps pace at both speeds with
a lot of headroom (batch is 50 to 77 times faster than real time), and final text trails the
audio by about 2.4 to 3.9 s of wall time. At 2x that is about 5 to 8 s of video, well inside a
20 to 30 s comment window. Recognition errors roughly quadruple at 2x (1.9% to 7.7% after
formatting), and the errors land on exactly the words a skeptic lens cares about (numbers,
claims). So: transcribe at 1x and 1.5x as is; at 2x, widen windows and mark number claims heard
at 2x as "check the transcript", or suggest 1.5x, as the spec's risk table already says.

Limits of this measurement: synthetic speech is cleaner than real video audio (music, accents,
several speakers), so real-world errors will be higher at both speeds. Volatile (partial)
results were not measured; they arrive sooner than the final text timed here. Parakeet (the
engine on macOS 14 and 15) was not measured.

## Risks found

- **Unofficial transcript source.** The public transcript page is not a published API. In M0
  only the Android app client path returned text from a plain HTTP client. That path impersonates
  YouTube's own app, can break with any app or server change, and carries more terms risk than
  reading the web page. Google also challenged the first request from a cloud server address with
  a captcha. Handling: the provider has a per-source kill switch (`publicTranscript`), the app
  client path has its own switch (`allowAppClient`, off unless set), on-device speech is the
  fallback, metadata mode always works, and legal review comes before anyone outside Chibitek
  staff gets it. Turning the app client path on is a call for Erick, not Engineering.
  Erick made it on Oct 13, 2026 (spec decision 13): the app client path is on for
  Chibitek-signed-in people only, the same gate as the `publicTranscript` default, behind its
  own kill switch, until legal review. It stays off for everyone else. Settings, the managed
  preference and the remote flag can each still turn it off, and off wins.
- **Error 153 if the renderer origin ever changes.** The player works because the renderer is
  served from `http://127.0.0.1` with a referrer. A move to `file://` or a `no-referrer` policy on
  the main page would break playback (the control shows exactly that). Handling: keep the origin,
  count player error codes, keep the referrer fallback ready.
- **Autoplay with sound.** The spike played muted. Unmuted autoplay may need a click in some
  cases. Handling: the MVP starts playback from the person's click on the link.
- **Isolated second instance.** The spike ran a second copy of the signed app beside the Atomic
  already running on that Mac, with its own data folders, and killed only its own process group
  at the end. Two things leaked across anyway. The log folder (`~/Library/Logs/Atomic`) does not
  follow `--user-data-dir`, so the spike's server and updater lines landed in the shared logs.
  And the Atomic that was already running quit normally (its server logged SIGTERM) about one
  second after the third spike run ended. No code path was found that links the two, but the
  cause is not proven. Handling: run the player spike only on a Mac with no Atomic session open,
  and never point the spike tooling at a person's real data folder.

## Not done in M0

- No build with Watch-Along code was made, signed, notarized or published. The spike ran against
  the existing signed 0.1.128 build. Publishing spike code to the update feed needs Erick's
  explicit OK and was not asked for.
- App audio capture from the player into the speech engine was not wired; item (d) fed audio
  files at playback pace instead.
- Windows was not measured.
