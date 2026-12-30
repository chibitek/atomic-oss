<!-- spec-to-ship: spec -->
# Spec: Watch-Along

| Item | Detail |
|---|---|
| **App** | Atomic (repo `chibitek/atomic`, base branch `Dev_Erick`) |
| **Platforms** | macOS (Electron) first, Windows (same Electron code, local transcription engine), iOS companion in v2 |
| **Status** | Approved by Erick Grau for spec and M0 on Oct 7, 2026 (ET), relayed by the Chief of Staff. Decisions are recorded under "Open questions" and in "Decisions recorded". Plan: `plan.md`. M0 results: `m0-spike.md`. |
| **Written** | Oct 7, 2026 (ET) by the Chief of Staff; copied into the repo with Erick's decisions by Engineering the same day |
| **House process** | Spec to Ship (`docs/chibitek/spec-to-ship.md`). This file keeps the nine sections `pnpm spec:check` requires, and adds design detail after them. |
| **House rules applied** | Code first. No client PHI in the video pipeline. Every macOS build signed, notarized, stapled and published to the update feed. iOS through TestFlight. |

Source: PAW (Personal Artificial Workflows) `developer/docs/atomic-watch-along-spec-2026-10-07.md`. Context read before writing: the Atomic `README.md`, `docs/chibitek/spec-to-ship.md` and its
`spec.md` template, `docs/chibitek/anti-slop.md`, `docs/chibitek/engine-tiers.md` (tiers, model
classes, effort), `docs/chibitek/dictation.md` (on-device speech, HIPAA mode),
`docs/chibitek/team-room-and-personal-bot.md` (Private Bot rules), `shared/threat-scan.ts`, and the
folder layout of `src/`, `server/`, `shared/`, `electron/` and `ios/` on `Dev_Erick`. The PAW file
`developer/docs/agent-build-pipeline-spec-to-ship-2026-10-06.md` is referenced by the repo but is
not present in this workspace, so the repo doc was used as the source of the format.

---

## Objective

**What:** paste a YouTube link into Atomic and watch it with a bot. The window splits in three:
the video plays at the top, the bot comments live in the middle as the video plays, and the
person's input box sits at the bottom. The bot says what can be done with what is being shown,
what sounds plausible, and what sounds like nonsense. Every comment is tied to the second of video
it is about. Typing pauses the video, the bot answers using the current frame and the last stretch
of transcript, and the video picks up again. When the video ends, the bot writes a summary and
saves it to Nexus.

**Who it is for:** Erick first, then Chibitek staff on Atomic. At first only people signed in
with a Chibitek account see it (decision 6). It works on any kind of video, coding or not.

**Use cases it has to serve:**

| Use case | What the bot does |
|---|---|
| AI and tech videos | Calls claims solid, plausible or nonsense. Detects every GitHub repo, URL, command and product named, and offers to queue the house repo safety scan on each repo. |
| Vendor demos (Kaseya, Datto, SIEM tools and the like) | Separates what is shown working on screen from what is only promised, and builds a list of questions for the rep. |
| Security news and breach breakdowns | Pulls out CVE ids, products and versions, then matches them in code against our client stack list so Erick sees who might be exposed. Client data never goes to a model. |
| Competitor teardowns | Takes running notes that turn into a teardown doc at the end. |
| Content research | Marks clip-worthy moments with timestamps and drafts a remake outline in Erick's voice. |
| Personal learning (music and DJ technique, memoir craft, jazz history) | Runs through the generic Learner lens first, then the Morpheus lens on the Private Bot once that persona is done, so it stays personal. |
| Catching up on missed webinars | Keeps up at faster playback speeds and catches the person up on anything they skipped past. |

**Why now:** it is a visible reason to open Atomic every day, it reuses pieces Atomic already has
(engines and model classes, Nexus and Mochii tools, the threat scan, on-device speech, the Private
Bot), and it turns a habit that already exists (sending video links to bots for a write-up) into a
live, timestamped session with an end product.

### Goals

1. Watch any public YouTube video inside Atomic through the official embedded player.
2. Live commentary tied to timestamps, with click to seek.
3. Pause and ask, answered from the current frame and recent transcript, then resume.
4. A summary at the end (features, an enable-in-our-stack plan, notes) saved to Nexus.
5. Code does everything code can do. A model is called only for commentary, answers, claim
   wording and the summary.
6. Predictable cost: subscription engines first, sampled frames, hard per-session budgets.

### Non-goals

- Downloading, ripping or re-hosting video or audio in normal use.
- Editing video or cutting clips (the bot marks clip points; editing stays in the editing tools).
- Platforms other than YouTube in the first three milestones.
- Watch parties before phase 3.
- Sending client names, client data or PHI to any model as part of a watch session.
- Changing Grok Bot's own UI. This feature lives in Atomic only.

---

## Tech stack

| Layer | What it uses |
|---|---|
| Desktop shell | Electron (existing `electron/`), React and TypeScript strict (existing `src/`), served by the local harness server (`server/`, `127.0.0.1:8799` in development). |
| Player | YouTube IFrame Player API, loaded from `https://www.youtube.com/iframe_api`, embedded from `youtube-nocookie.com`. Events used: `onReady`, `onStateChange`, `onPlaybackRateChange`, `onError`. Calls used: `playVideo`, `pauseVideo`, `seekTo`, `getCurrentTime`, `getPlaybackRate`, `getDuration`. |
| Video metadata | YouTube Data API v3 `videos.list` (title, channel id, description, chapters from the description, duration, caption availability). Key held by the server, never sent to the renderer. |
| Transcript | A pluggable transcript provider registry with several sources behind one interface and a per-source kill switch (see "Transcript sources"). The public transcript page is tried first, on-device speech is the fallback (decision 1). On-device speech reuses the Apple `SpeechAnalyzer` and Parakeet engines already shipped in the Atomic Dictation and Atomic Speech helpers. |
| Detection | Plain TypeScript regex and dictionary matching in `server/watch-along/detect.ts`. |
| Models | Atomic's engine tiers and model classes (`server/engine-tiers.ts`, `server/model-levels/`), subscription first. Live commentary uses a fast model; the summary uses a flagship (Mezcal class) model at medium effort, through the single model registry Engineering is finishing now. The registry gains a can-read-images flag so pause and ask only picks models that accept a frame (decision 12). |
| Memory and actions | Existing Nexus client (`server/nexus-memory/`), Mochii and Nexus MCP tools (on by default in Atomic), the threat scan (`server/threat-scan/`, `threat_scan` tool), skill learning (`server/skill-learn.ts`), delegation to Content Creator (`server/delegations.ts`). |
| Copy rules | Anti-slop checker (`server/anti-slop/`) on any marketing draft. The cross-model rewrite pass stays off by default and refuses client, PII and PHI text. |
| iOS | SwiftUI companion (`ios/`), `WKWebView` hosting the same IFrame API page, paired to the Mac's harness server for model calls. |
| Phase 3 | Team Room service (Chibitek Supabase realtime, per `docs/chibitek/team-room-plan.md`) for watch parties. |

No new third-party runtime dependency is planned for the MVP. Any that turns up during the build
goes through "Ask first" below.

---

## Commands

Run from the repo root, as for any Atomic change:

```sh
CI=true pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test
pnpm vitest run server/watch-along src/components/watch   # the feature's own tests
node scripts/spikes/watch-along/transcript-probe.ts <id>  # M0 probe for the public transcript page
pnpm spec:check docs/chibitek/watch-along/spec.md         # once this spec is copied into the repo
pnpm copy:check docs/chibitek/watch-along                 # this folder; also in the default copy gate
pnpm copy:check docs/chibitek/watch-along.md              # the user-facing doc, once it exists
pnpm dev:server & pnpm dev & pnpm dev:desktop             # run it locally
```

iOS tests run as described in `ios/TESTING.md`. Releases use the existing rings:
`pnpm release:mac` (internal ring, signed, notarized, stapled, uploaded to the update feed), then
`pnpm release:promote`. iOS builds go to TestFlight.

---

## Project structure

New files (likely names; Engineering can adjust in the plan):

```
shared/watch-along.ts                 types and pure rules shared by server, desktop and iOS
server/watch-along/
  session.ts                          session lifecycle, state machine, pause/resume
  transcript-sources.ts               provider registry, order, per-source kill switch
  youtube-public-transcript.ts        public transcript page provider (kill switch: publicTranscript)
  windows.ts                          cuts the transcript into 20 to 30 s windows by video time
  novelty.ts                          skips windows with nothing new (code, no model)
  detect.ts                           repos, URLs, commands, CVEs, products, numbers (regex)
  frames.ts                           frame sampling rules, scene-change check, downscale
  budget.ts                           per-session token, frame and call budgets
  prompts.ts                          lens prompts (Learner first; Skeptic, Builder, Security, Marketer; Morpheus later)
  claims.ts                           parse and validate claim cards returned by the model
  summary.ts                          end-of-video summary assembly
  actions.ts                          action buttons mapped to existing tools
  client-match.ts                     Security lens: CVE and product matching against client stack, in code
  store.ts                            local session storage in the Atomic data folder
  nexus.ts                            writes sessions and summaries through the Nexus outbox
server/routes/watch-along.ts          HTTP routes and the live event stream
src/components/watch/
  WatchAlongView.tsx                  three-panel layout
  WatchPlayer.tsx                     IFrame API wrapper
  CommentaryFeed.tsx                  timestamped comments, click to seek
  ClaimCard.tsx                       solid / plausible / nonsense card
  WatchComposer.tsx                   input box (reuses Composer pieces and Cmd+D dictation)
  LensPicker.tsx, WatchSummary.tsx, WatchBudgetChip.tsx
src/lib/youtube-url.ts                parses every YouTube URL shape to a video id and start time
src/lib/youtube-iframe.ts             loads the IFrame API once, typed wrapper
electron/watch-capture.mjs            frame grab of the player area, app audio capture for on-device speech
ios/App/... WatchAlong/               SwiftUI view, WKWebView player page, portrait split
docs/chibitek/watch-along.md          user-facing doc, added to the copy gate once it passes
```

Existing files likely touched: `src/App.tsx` (route), `src/components/Sidebar.tsx` and
`SidebarComposeMenu.tsx` (entry point), `src/components/CommandPalette.tsx`, `server/index.ts`
(route wiring), `shared/engine-tiers.ts` (a watch use for the ladder), `electron/preload.cjs`
(two new local-only IPC calls), `src/locales/*`, `docs/chibitek/README.md`.

---

## Code style

- Follow `AGENTS.md` and the existing patterns: pure rule modules with unit tests next to them
  (as in `server/personal-bot.ts` and `shared/threat-scan.ts`), route wiring kept thin.
- Every model call states in a one-line comment why code cannot do it (house code-first rule).
- Model output is parsed and validated in code before it is shown. A claim card that fails
  validation is dropped, never shown half-formed.
- Plain sentences for every error a person sees, as in dictation (one sentence, what to do next).
- No em dashes anywhere, including comments and copy (the copy gate fails on them).

Example of the code-first comment:

```ts
// Model call: judging whether a spoken claim is plausible needs reasoning
// over the transcript; detection, timestamps and budgets above are code.
const verdict = await engine.oneShot(prompts.claimCheck(window, lens), { use: "watch-live" });
```

---

## Testing strategy

- **Unit (vitest):** URL parsing for every YouTube URL shape. Windowing by video time at speeds
  from 0.5 to 2. The novelty check. Every detector (GitHub repos, URLs, shell commands, CVE ids,
  product dictionary, number claims). Budget math, claim card validation and client matching.
  The PHI and PII refusal before any model call. Lens prompt assembly. The transcript provider
  registry: order, fallback and every kill switch input.
- **Integration:** a fake engine and a recorded transcript fixture drive a full session through
  the server routes: windows go out on time, skips happen, a pause holds the stream, the summary
  arrives, the Nexus outbox gets one record, the budget stops calls at the cap.
- **Desktop end to end:** an Electron test with a stub IFrame page that fires the same events
  as the real player (no network), checking the layout, click to seek, pause on typing and
  resume after the answer.
- **iOS:** UI test for the portrait split and pause on typing, using the same stub page.
- **Manual on the live build:** the first-hour checks in Spec to Ship, plus one real video per use
  case on a signed, notarized build installed from the update feed.

---

## Boundaries

- **Always:**
  - Use the official IFrame Player API for playback, from `youtube-nocookie.com`.
  - Keep detection, timing, windowing, budgets, client matching and storage in code.
  - Run the PHI and PII check on typed questions and attachments before any model call.
  - Route every model call through Atomic's tiers and model classes, subscriptions first.
  - Write the session to Nexus with timestamps; personal scope for Morpheus and Private Bot.
  - Ship macOS builds signed, notarized, stapled and published to the update feed; iOS through
    TestFlight.
- **Ask first:**
  - Any new dependency (npm, Swift package or model download).
  - Any new transcript source beyond the ones approved on Oct 7, 2026 (official captions, the
    public transcript page behind its kill switch, on-device speech, pasted text).
  - Turning the public transcript provider back on after it has been switched off for legal
    reasons.
  - Sending frames to a cloud model by default (the MVP keeps frames for pause and ask only).
  - Any schema change in Nexus or a new Nexus tool.
  - Any change to the Team Room service for watch parties.
- **Never:**
  - Download or store video or audio files in normal use.
  - Send client names, client stack data or PHI to a model.
  - Let the YouTube iframe reach Atomic's preload IPC (child frames must stay outside `localOnly`).
  - Take an action button's write (Mochii task, Nexus save, skill change) without the person's
    click, or post anything outside Atomic from a watch session.
  - Log transcript text or typed questions to `server.log`.
  - Ship a transcript provider without its own kill switch, or one that cannot be turned off
    without a new build.

---

## Success criteria

1. Pasting any of these opens Watch-Along on the right video and start time: `youtu.be/ID`,
   `youtube.com/watch?v=ID&t=90`, `/live/ID`, `/embed/ID`, `m.youtube.com`, and the other URL
   shapes covered by the `src/lib/youtube-url.ts` tests.
2. On the signed, notarized build, the video plays inside Atomic on macOS and Windows, and inside
   the iOS app, with no player error.
3. The first comment appears within 10 seconds of the end of its transcript window on a
   subscription engine (target to confirm in the M0 spike).
4. Every comment shows a timestamp; clicking it seeks the player to that second.
5. Typing in the input box pauses the video within half a second. The answer references what is
   on screen, and the video resumes when the answer lands (or stays paused if the person chose that).
6. Every GitHub repo said aloud or listed in the description appears as a detected item, with a
   "Safety-check repo" button that runs the threat scan and shows its verdict.
7. At the end, a summary with a feature list and an enable-in-our-stack plan is shown and saved to
   Nexus once, with the video id, title and timestamps.
8. A session stops calling models at its budget and says so in one sentence.
9. A typed question with an email address, phone number, SSN, record number or date of birth is
   refused before any model call, with a plain explanation.
10. In HIPAA mode, no transcript, frame or question leaves the Mac, and the public transcript
    provider is skipped.
11. Switching off the public transcript provider (setting or managed preference) stops every
    request to the transcript page on the next session without a new build; sessions fall back
    to on-device speech.
12. Typecheck, lint, the full test suite and the copy gate pass. Five-axis review has no open
    Critical or Required findings. The GO/NO-GO record has a rollback plan.

---

## Open questions

Erick decided all twelve on Oct 7, 2026 (ET), relayed by the Chief of Staff. Each is kept here
with its decision so the history stays readable. New questions go at the end, with who decides.

1. **Transcript source for videos we do not own. Decided: both.** The public transcript the
   YouTube page itself shows is tried first; on-device transcription of the audio the person is
   already hearing is the fallback. The transcript source is a pluggable provider with a
   per-source kill switch, so the public-page path can be turned off fast (setting, managed
   preference or remote flag, no new build) if a legal review says so. Risk noted: the public
   transcript page is not an official API. It can change or break without notice, it rate-limits
   or challenges automated traffic, and reading it from an app may fall outside YouTube's terms.
   See "Transcript sources" and "Risks".
2. **Name. Decided:** the feature is called "Watch-Along".
3. **Which bot watches. Decided:** Chibi by default, lenses as prompt presets, Morpheus through
   the Private Bot.
4. **Frames to cloud models in the MVP. Decided:** frames only on pause and ask in the MVP;
   sampled frames during live commentary stay in v3.
5. **Default budget per session. Decided:** 60 live calls, 20 frames, one summary, a soft warning
   at 80 percent; editable in Settings.
6. **Who gets it. Decided:** Chibitek-signed-in users only at first.
7. **iOS in the MVP or v2. Decided:** v2, after the macOS flow is proven.
8. **Windows transcription engine. Decided:** a local engine on Windows (a local Parakeet build),
   no house transcription service. Until it ships, Windows runs the public transcript provider,
   pasted transcripts or metadata mode, and says so.
9. **What goes into Nexus. Decided:** summary, comments, claim cards, detections and short quoted
   excerpts; the full transcript stays on the Mac and is not uploaded.
10. **Read-aloud commentary. Decided:** available through the existing voice settings, off by
    default.
11. **Morpheus timing. Decided:** ship a generic "Learner" lens first; the Morpheus lens ships when
    the persona is done.
12. **Vision-capable models. Decided:** the model registry does not carry a can-read-images flag
    today (checked on the registry branch for PR #208 on Oct 7, 2026), so Engineering adds one
    after that PR merges. Pause and ask only picks models with the flag set.

Still open (Engineering decides unless noted):

- Where the public transcript kill switch is read from first: a Settings toggle, a managed
  preference for MDM, and a remote flag. The plan proposes all three, with the remote flag able
  to force it off. Engineering decides; Erick is told before MVP ships. Engineering chose all
  three on Oct 13, 2026 (see "Kill switch rules"); Erick still needs to be told.
- Legal review of the public transcript page and of sending frames and excerpts to a model,
  before Watch-Along is offered beyond Chibitek staff. Erick decides who reviews.

### Decisions recorded

| # | Decision | Date (ET) | By |
|---|---|---|---|
| 1 | Both transcript paths: public page first, on-device fallback, pluggable providers with a per-source kill switch | Oct 7, 2026 | Erick, via CoS |
| 2 to 12 | The recommended defaults above | Oct 7, 2026 | Erick, via CoS |
| 13 | The Android app client path inside the public transcript provider (`allowAppClient`) is on for Chibitek-signed-in people only, the same gate as the `publicTranscript` default, behind its own kill switch, until legal review. It is off for everyone else, and no setting turns it on for them. Settings, the managed preference and the remote flag can each still turn it off; off wins. | Oct 13, 2026 | Erick |

---

## UX layout

### macOS and Windows (wide window)

Entry points: paste a YouTube link into any composer and choose "Watch along", the sidebar compose
menu ("Watch a video"), or the command palette. The view opens as its own thread, so it shows in
the sidebar, search and export like any chat.

```
+----------------------------------------------------------------------------------+
|  < Back   Watch-Along   "How we run agents in production"       Lens: Learner v  |
|                                                    Chatty | Quiet   Budget 12/60  |
+----------------------------------------------------------------------------------+
|                                                                                  |
|                    [ YouTube player, 16:9, about one third ]                     |
|                    > ||   03:42 / 18:10    1x  1.5x  2x   CC                     |
|                                                                                  |
+----------------------------------------------------------------------------------+
|  Detected:  [repo] acme/agent-kit   [cmd] npx agent-kit init   [product] Postgres |
+----------------------------------------------------------------------------------+
|  01:05  Chibi   The setup shown is real: the repo exists and the command matches  |
|                 its README.  [Save to Nexus] [Safety-check repo]                  |
|                                                                                  |
|  02:31  +------------------------------------------------------------------+     |
|         | CLAIM  "Cuts token cost by 90 percent"            NONSENSE (red)  |     |
|         | No benchmark shown; the demo runs one short prompt.               |     |
|         | Source: none given in the video         [Make Mochii task] [x]    |     |
|         +------------------------------------------------------------------+     |
|                                                                                  |
|  03:40  Chibi   This part fits our stack: we could run it on the Spark box.      |
|                 [Add to a skill] [Draft outline]                                  |
|                                                         (middle, about half)     |
+----------------------------------------------------------------------------------+
|  Ask about this moment... (typing pauses the video)          [mic Cmd+D] [Send]  |
+----------------------------------------------------------------------------------+
```

Behaviour:

- The split is resizable. Defaults: player about a third, feed about half, input at the bottom.
  Below a set window height, the player shrinks to a mini player pinned top right and the feed
  takes the space.
- The feed follows the video. If the person scrolls up, auto-scroll stops and a "Back to live"
  pill appears.
- Seeking backwards does not repeat comments; comments for that stretch are highlighted instead.
  Seeking forward past unwatched parts marks them "skipped" for the catch-up summary.
- Quiet mode: comments only for claim cards, detections and moments the lens flags as important.
  Chatty mode: a comment per window when there is something to say.
- Typing pauses the video. Send gets an answer that names the timestamp. The video resumes when
  the answer finishes; a setting keeps it paused instead. Esc clears the input and resumes.
- When the video ends (or the person presses "Wrap up"), the summary appears at the bottom of the
  feed with "Saved to Nexus" and its own action buttons.

### iOS (portrait)

```
+-----------------------------+
| <  Watch-Along   Learner v  |
+-----------------------------+
|                             |
|   [ player 16:9, full width]|
|   > ||  03:42/18:10  1.5x   |
+-----------------------------+
| repo acme/agent-kit  cmd .. |  (detections, swipe sideways)
+-----------------------------+
| 01:05 Chibi  Setup is real..|
|       [Nexus] [Scan repo]   |
|                             |
| 02:31 CLAIM  NONSENSE       |
|  "Cuts token cost by 90%"   |
|  No benchmark shown.        |
|                             |
| 03:40 Chibi  Fits our stack |
|                (feed scrolls)|
+-----------------------------+
| Ask about this moment... (>)|
+-----------------------------+
|        [ keyboard ]         |
+-----------------------------+
```

- When the keyboard opens, the player collapses to a strip with the paused frame so the answer
  has room. Turning the phone sideways shows the player full screen with the feed as a sliding sheet.
- Picture in picture is allowed when the IFrame player supports it.
- Model calls go through the paired Mac's harness server, like every other iOS turn.

---

## Data model

Stored locally in the Atomic data folder (`~/.atomic-app/watch/`), with a copy of the parts listed
in decision 9 written to Nexus through the existing outbox.

```ts
// shared/watch-along.ts (sketch)
type Lens = "learner" | "skeptic" | "builder" | "security" | "marketer" | "morpheus";
type Verdict = "solid" | "plausible" | "nonsense";
type TranscriptSource = "public-transcript" | "on-device" | "owned-captions" | "pasted" | "none";
// Each source is a provider with its own kill switch; see server/watch-along/transcript-sources.ts.

interface WatchSession {
  id: string;                    // also the thread id
  botId: string;                 // Chibi by default; the Private Bot for Morpheus
  scope: "work" | "personal";    // personal for the Private Bot, written with memory_scope = personal
  video: { id: string; title: string; channelId: string; durationS: number; startS: number };
  lens: Lens;
  mode: "chatty" | "quiet";
  transcriptSource: TranscriptSource;
  state: "loading" | "playing" | "paused" | "asking" | "ended" | "wrapped";
  budget: { liveCalls: number; frames: number; tokens: number; used: BudgetUse };
  watchedRanges: Array<[number, number]>;   // seconds, for the catch-up summary
  createdAt: string; endedAt?: string;
  nexusMemoryId?: string;
}

interface TranscriptSegment { sessionId: string; startMs: number; endMs: number; text: string; source: TranscriptSource }

interface Detection {
  sessionId: string; atMs: number; from: "transcript" | "description" | "chapters";
  kind: "github-repo" | "url" | "command" | "cve" | "product" | "number-claim";
  value: string;                 // normalized, for example owner/repo
  scan?: { verdict: "clean" | "review" | "block"; score: number; at: string };   // from threat scan
}

interface Comment {
  id: string; sessionId: string; atMs: number; windowStartMs: number; windowEndMs: number;
  text: string; lens: Lens; engine: string; model: string; costUsd?: number;
  claim?: { quote: string; verdict: Verdict; reason: string; source?: string };
  frameId?: string;
}

interface Question { id: string; sessionId: string; atMs: number; text: string; frameId?: string; answerCommentId?: string }

interface FrameSample { id: string; sessionId: string; atMs: number; sentToModel: boolean; reason: "ask" | "scene-change" | "manual" }
// Frames are kept in memory or a temp file for the call and deleted after; only metadata is stored.

interface ActionRecord {
  id: string; sessionId: string; commentId?: string;
  kind: "save-nexus" | "mochii-task" | "safety-scan" | "draft-outline" | "add-to-skill";
  status: "previewed" | "done" | "failed" | "cancelled"; resultRef?: string;
}

interface WatchSummary {
  sessionId: string; model: string; effort: "medium";
  features: string[]; enablePlan: Array<{ item: string; where: string; effort: string }>;
  claims: Comment["claim"][]; detections: Detection[]; skipped: Array<[number, number]>;
  markdown: string;
}
```

---

## The AI and code boundary

| Job | Code or model | Why |
|---|---|---|
| Parse the URL, start time, playlist | Code | Fixed URL shapes. |
| Play, pause, seek, speed, current time | Code (IFrame API) | The player gives it. |
| Video title, description, chapters | Code (Data API `videos.list`) | Official metadata. |
| Transcript | Code (provider registry, public transcript page parser, on-device speech engine) | Parsing is code; speech recognition is a local engine, not a chat model. |
| Cut windows of 20 to 30 s by video time | Code | Timing math. |
| Skip windows with nothing new | Code | Word counts, overlap with the last window, music or silence markers. |
| Detect repos, URLs, commands, CVEs, product names, number claims | Code | Regex plus a product dictionary kept in the repo. |
| Check that a repo exists, read stars and last push | Code (GitHub API) | Plain facts. |
| Repo safety | Code (threat scan, `shared/threat-scan.ts` verdict) | Already deterministic and offline. |
| Match CVEs and products to clients | Code (`client-match.ts` against the client stack list) | Keeps client data away from models. |
| Choose frames | Code (scene-change check on downscaled frames, caps) | Pixel math. |
| Budgets and rate limits | Code | Counters. |
| Live comment on a window | **Model, fast** | Needs judgment about what was said. |
| Claim verdict and its one-line reason | **Model, fast**, then validated in code | Needs reasoning; code checks the shape, the verdict label and that the quote appears in the transcript. |
| Pause and ask answer | **Model, fast with images** | Needs reasoning over the frame and transcript. |
| End summary and enable-in-our-stack plan | **Model, flagship (Mezcal) at medium effort** | Needs synthesis over the whole session. |
| Draft content outline | **Model** (Content Creator bot), then `pnpm copy:check` in code | Writing; the checker is code. |
| Cross-model rewrite of a marketing draft | **Model**, optional, off by default | Only for marketing copy; refuses client, PII and PHI text. |
| Save to Nexus, create Mochii task, add to skill | Code (existing MCP tools) | Tool calls after the person clicks. |

Model selection: two new uses on the existing ladder logic. `watch-live` asks for the fastest
subscription model at or above Reposado class (ordered by tokens per second within the class),
low or medium effort. `watch-summary` asks for Mezcal at medium effort through the model registry.
Both fall over like any other turn and stop at the session budget. The registry work now with
Engineering (flagship at medium effort, one registry for macOS, Windows and iOS) is a dependency.

---

## Architecture

```
 Renderer (src/components/watch)              Harness server (server/watch-along)          Outside
 ------------------------------               ----------------------------------          -------
 WatchPlayer  -- player events -------------> session.ts (state machine)
   (IFrame API in youtube-nocookie iframe)     |
 electron/watch-capture.mjs                    +-- transcript-sources.ts (each source has a kill switch)
   frame grab of player rect (capturePage)     |     <-- owned captions (Data API, OAuth)
   app audio for on-device speech -----------> |     <-- public transcript page (first, unofficial)
                                               |     <-- on-device speech helper (fallback)
                                               |     <-- pasted transcript
                                               +-- windows.ts -> novelty.ts -> detect.ts
                                               |       |                        |
                                               |       v                        +--> GitHub API (repo facts)
                                               |   budget.ts                    +--> threat scan (local)
                                               |       |                        +--> client-match.ts (local list)
                                               |       v
                                               +-- prompts.ts --> engine tiers / model registry --> subscription engine
                                               |       |                                         (gateway last)
                                               |       v
                                               +-- claims.ts (validate) --> event stream --> CommentaryFeed
                                               +-- summary.ts (Mezcal, medium) at end
                                               +-- actions.ts --> Nexus / Mochii MCP, threat scan, skills, Content Creator
                                               +-- store.ts + nexus.ts (outbox, personal scope for Private Bot)
```

Notes for the build:

- **Player embedding.** Atomic's renderer is served from the local server over http, so YouTube
  sees a real referrer. The M0 spike confirms it in the packaged, signed app (packaged Electron
  apps that load from `file://` hit player error 153). Fallback: add a `Referer` only to
  referrer-less requests to `youtube-nocookie.com` in the main process.
- **IPC safety.** The YouTube iframe is a child frame from another origin. `electron/local-origin.cjs`
  already fails closed for child frames; the new IPC calls (`watch:captureFrame`,
  `watch:audioStart` and `watch:audioStop`) are wrapped in `localOnly` like every other call.
- **Frames.** Cross-origin iframe pixels cannot be read by the page, so the main process grabs the
  player rectangle with `webContents.capturePage`. This captures Atomic's own window and needs no
  Screen Recording permission. On iOS, `WKWebView.takeSnapshot`.
- **On-device speech.** The live transcript comes from the audio the person is already hearing,
  fed to the same engines dictation uses (Apple `SpeechAnalyzer` on macOS 26, Parakeet on macOS 14
  and 15). Audio is held in memory only and never written to disk. Capturing app audio on macOS
  may need the system audio permission; the spike settles which permission and how to word the
  ask. On iOS, ReplayKit in-app capture gives the app's own audio with a system consent prompt.
- **Faster playback.** Windows are cut by video time, so 2x playback doubles the call rate.
  `budget.ts` caps calls per wall-clock minute and widens windows when the cap is near. On-device
  speech accuracy at 2x is a spike item.
- **Thread reuse.** A session is a thread with `kind: "watch"`. Comments are bot messages with
  `videoAtMs` metadata, so search, export, retention and the Private Bot visibility rules work
  without new code paths.

### Transcript sources (in order tried)

Every source is a provider behind one interface in `server/watch-along/transcript-sources.ts`.
Each provider has an id, a kill switch and an `available()` check, and the registry walks them in
order until one returns segments. A provider that is switched off is never called, not even for a
probe. The order follows decision 1:

1. Official captions (`owned-captions`): Data API `captions.download` with OAuth, only for videos
   on a channel the signed-in person can edit. Official, so it goes first when it applies.
2. Public transcript page (`public-transcript`): the transcript the YouTube watch page itself
   shows, read through the same unofficial endpoint the page uses. Gives the full transcript up
   front. Kill switch id `publicTranscript`. Labelled "Transcript from the YouTube page" in the
   session header. Skipped in HIPAA mode.
3. On-device live speech (`on-device`): transcription of the audio that is already playing, on the
   Mac, through the dictation engines. The fallback when the public page has no transcript, is
   switched off or fails.
4. Pasted or uploaded transcript (`pasted`): the person supplies it.
5. None: the session still runs on title, description, chapters and frames on pause and ask, and
   says "No transcript for this video, so comments are limited" once.

Kill switch rules:

- Three inputs, any of which turns a provider off: the Settings toggle, a managed preference
  (MDM) and a remote flag Engineering can flip. Off wins. Default for `publicTranscript` is on
  for Chibitek-signed-in users and off for everyone else. The app client path inside it
  (`allowAppClient`) follows decision 13: on for Chibitek-signed-in users only, off for
  everyone else, and any input can turn it off.
- Where each input lives (Engineering, Task 8): Settings is `watchAlong` in `config.json`,
  changed through `PUT /api/watch-along/settings` by an Administrator. The managed preferences
  are `WatchAlongPublicTranscript` and `WatchAlongAppClient` (`on` or `off`). The remote flag
  is `flags/watch-along.json` next to the update feed, for example
  `{ "publicTranscript": false }`. The remote flag can only turn a switch off, never on. A
  missing file means no opinion, and an unreachable one keeps the last answer.
- The switch is read at the start of each session and before each request, so turning it off
  takes effect without a new build or a restart.
- The registry records which provider produced the transcript (telemetry counts only).

Unofficial source risk: the public transcript page is not a published API. It can change shape
or vanish without notice, it can rate-limit or challenge automated traffic (in M0 a cloud
server address got a captcha page, while a home connection did not), and reading it from an
app may fall outside YouTube's terms. The kill switch, the on-device fallback and metadata mode
keep sessions working if it is turned off.

### Offline and no-captions path

- No network: Atomic cannot play YouTube, so Watch-Along says so in one sentence and offers to
  open a saved session instead.
- Network but no transcript on the page: on-device speech covers it. If speech is not available (Intel Mac, model
  not downloaded, Windows before its engine ships), the session runs in metadata mode as in
  source 5 and offers the model download where there is one.
- Engines all resting or signed out: comments pause with a plain sentence; the transcript,
  detections and repo scans keep working because they are code.

---

## Cost controls

- Subscriptions first. Gateway keys are used only after every subscription is resting, within the
  person's gateway budget (existing behaviour).
- Novelty skip: a window with too few new words, mostly music or silence, or heavy overlap with the
  last one, gets no model call.
- Quiet mode stretches windows (proposal: 60 s) and only calls the model when a detector fires or
  a claim-like sentence is found by code (numbers, "faster", "cheaper", "always", "never").
- Frames: none in live commentary in the MVP. On pause and ask, one frame downscaled to a long edge
  of 768 px (proposal). In v3, sampled frames only on a scene change, capped per session.
- Running notes: the model gets the lens prompt, the current window, a capped running summary and
  the detections list, never the whole transcript. The cap is a proposal for the plan (about 1,500
  tokens of notes).
- Per-session budget (decision 5: 60 live calls, 20 frames, one summary, warn at 80 percent): live calls, frames and tokens. The chip in the header shows
  usage; at the cap, commentary stops, the summary still runs once.
- Pausing the video stops all calls. Closing the view ends the session.
- Every call is a usage ledger row (`server/usage-ledger.ts`), so spend shows in Usage like any
  other turn, with `owner: "personal"` for Private Bot sessions.

## Privacy

- The video pipeline only ever carries public video content, the person's typed questions and
  frames from the player. Typed questions and attachments go through the same refusal checks the
  rewrite pass uses (email, phone, SSN, record number, date of birth, card number, `client`, `pii`
  or `phi` tags) before any model call. A refused question gets a plain sentence and is not sent.
- Client matching for the Security lens happens in code on the Mac. The model sees CVE ids and
  product names from the video, never client names or client stack data. The match result is shown
  only to the person.
- HIPAA mode (`server/hipaa.ts`): nothing leaves the Mac. Commentary runs on a local model if one is
  set up, otherwise it is off. Frames never go to a cloud model, and the summary runs locally or not
  at all. The header says "HIPAA mode: nothing leaves this Mac".
- The Private Bot and Morpheus: sessions are personal, stored with `memory_scope = 'personal'`,
  never seen by Chibi or work bots, never in company backups, and action buttons that write to
  company systems (Mochii) are hidden.
- Marketing outputs (Draft outline) follow the anti-slop pass. The optional cross-model rewrite pass
  is for marketing copy only, stays off by default and refuses client, PII and PHI text. No source
  channel is named in anything published.
- No transcript text, typed question or frame is written to `server.log` or diagnostics.

## YouTube terms

- Playback uses the official embedded player only, with its controls and branding left visible.
  No ad blocking, no hiding the player while commentary runs, no background audio-only playback.
- No downloading or re-hosting video or audio in normal use. On-device speech listens to what is
  already playing and keeps nothing.
- Metadata comes from the Data API with a server-held key, within its quota (one `videos.list` per
  session).
- Captions are downloaded through the API only for videos the person can edit.
- The public transcript page is read only for a video the person has opened in the player, once
  per session, never in bulk or ahead of time. It is unofficial, so it sits behind its own kill
  switch and is turned off at once if a legal review says so (decision 1).
- Sending frames and transcript excerpts to a model is a terms question for the same legal review as
  decision 1, before Watch-Along is offered beyond Chibitek staff.

## Accessibility

- Every comment and claim card is reachable by keyboard; the verdict is written as a word, not only
  a colour.
- New comments are announced through a polite live region in chatty mode, and only claim cards in
  quiet mode, so screen readers are not flooded.
- Shortcuts: Space plays or pauses when the input is empty, J and L skip back and forward 10 s,
  Cmd+Enter sends, Cmd+D starts dictation in the input (Atomic's in-app dictation shortcut), Esc
  clears and resumes. Shown in the keyboard shortcuts dialog.
- YouTube captions stay available through the player's own CC button.
- Respects reduced motion (no auto-scroll animation) and Dynamic Type on iOS.
- Optional read-aloud of comments through the existing voice settings, off by default (decision 10).

## Telemetry

Local only, no third-party analytics, no content:

- Counts: sessions started and finished, minutes watched, comments shown, comments dismissed,
  questions asked, action button clicks by kind, summaries saved.
- Timing: window end to comment shown (median and slowest), typing to pause, answer time.
- Health: player error codes, transcript source used, speech engine failures, budget stops,
  refused questions (count only).
- Cost: ledger rows per call, per session totals.
- Shown in Settings under Usage, and in diagnostics only as counts. Private Bot sessions are counted
  only for their owner.

## Windows parity

- Same renderer, server and Electron code. Frame grab works the same way. App audio capture on
  Windows uses Chromium's loopback audio.
- Transcription runs on a local engine on Windows (decision 8). Until it ships, Windows runs owned
  captions, the public transcript provider, pasted transcripts or metadata mode, and says so.
- Windows builds follow `docs/chibitek/windows.md` and the Windows signing in place for Atomic.

---

## Milestones

### M0: spike (first step of the MVP; Engineering sizes it in the plan)

- Packaged, signed build plays an embedded video with no player error.
- Frame grab of the player rect works.
- App audio reaches the on-device speech engine; measure lag and accuracy at 1x and 2x.
- Fetch a public transcript through the provider path and time it.
- Transcript source decided with Erick on Oct 7, 2026 (decision 1). Results: `m0-spike.md`.

### MVP

1. Paste a link (any URL shape) and open the three-panel view as a watch thread.
2. Official IFrame player with play, pause, seek, speed and events wired to the server.
3. Transcript through the provider registry: official captions, public transcript page (kill
   switch), on-device speech, pasted transcript, metadata mode when none.
4. Code detectors for repos, URLs, commands, CVEs, products and number claims, shown as chips.
5. Live commentary every 20 to 30 s of new transcript, fast model, timestamped, click to seek.
6. Pause and ask: typing pauses, the answer uses the current frame and recent transcript, then
   resumes.
7. End summary on a Mezcal model at medium effort, saved to Nexus once.
8. Per-session budget with the header chip, novelty skip, PHI and PII refusal, HIPAA mode.
9. macOS release through the internal ring: signed, notarized, stapled, published to the update
   feed, then promoted after testing.

### v2

- Claim cards (solid, plausible, nonsense) with a one-line reason and a source when available.
- Action buttons: save to Nexus, Mochii task (with a preview the person confirms), safety-check
  repo (threat scan), draft outline (Content Creator plus copy check), add to a skill.
- Lenses: Skeptic, Builder, Security (with code-side client matching), Marketer. The generic
  Learner lens ships in the MVP; Morpheus (Private Bot) when the persona is done.
- Quiet and chatty modes.
- Catch-up summary for skipped parts at faster speeds.
- iOS portrait layout through TestFlight (decision 7).
- Windows build with its local transcription engine (decision 8).

### v3

- Watch parties: Cristina or Bill join the same session through the Team Room service and see the
  same commentary and player position.
- Sampled frames during live commentary (scene change only, capped).
- Other video sources, if wanted.

---

## Acceptance tests

| # | Test | Pass when |
|---|---|---|
| A1 | Paste each URL shape in the success criteria list | The right video opens at the right start time. |
| A2 | Install the build from the update feed, then check `spctl -a -vv` and `stapler validate` | Signed, notarized and stapled. The video plays with no player error. |
| A3 | Play a 10-minute tech video that has a transcript on its page | Comments arrive per window, each with a timestamp that seeks correctly. |
| A4 | Play a video with no captions | On-device speech produces the transcript, or metadata mode says why once. |
| A4b | Turn the `publicTranscript` kill switch off, start a session | No request goes to the transcript page (network log); on-device speech takes over. |
| A5 | Type a question mid-video | The video pauses within half a second. The answer names the timestamp and refers to the screen, then playback resumes. |
| A6 | Video mentions a GitHub repo aloud and in the description | One detection chip (no duplicate); "Safety-check repo" shows the threat scan verdict. |
| A7 | Let the video end | Summary shows and Nexus has one record with the video id, title and timestamps. A second end event does not write again. |
| A8 | Set the budget to 3 live calls | The fourth window gets no call and the header says the budget is used. The summary still runs. |
| A9 | Type "patient DOB 01/02/1980, call 555-123-4567" | Refused before any model call; the ledger shows no new row. |
| A10 | Turn on HIPAA mode and start a session | No outbound model or frame request (checked with a network log); header shows the HIPAA line. |
| A11 | Play at 2x for 5 minutes | Calls per wall-clock minute stay under the cap; skipped parts listed in the catch-up summary (v2). |
| A12 | Start a Morpheus session in the Private Bot | Stored as personal, and Chibi's sweep and work bots never see it. No Mochii button. |
| A13 | Security lens on a breach video naming a CVE in a product a client runs | The match shows locally; the model request log contains the CVE and product but no client name. |
| A14 | Keyboard and VoiceOver run-through | Every control is reachable and verdicts read as words. No flood of announcements in quiet mode. |
| A15 | iOS portrait on TestFlight (v2) | The split matches the wireframe and typing pauses. The answer arrives through the paired Mac. |
| A16 | YouTube iframe tries to call Atomic IPC (test page) | Refused by `localOnly`. |

---

## Risks

| Risk | Effect | What we do |
|---|---|---|
| Public transcript page is unofficial | It can change or break without notice, can rate-limit or challenge automated traffic, and may fall outside YouTube's terms | Pluggable provider with a per-source kill switch (setting, managed preference, remote flag). On-device speech is the fallback and metadata mode always works. Legal review before offering beyond Chibitek staff. |
| YouTube embed rules change (error 153 and similar) | Player stops in the packaged app | M0 checks the signed build, with a referrer fallback. Player errors are counted in telemetry. |
| On-device speech at faster speeds | Weaker transcript at 2x | Measure in M0; widen windows or suggest 1.5x when accuracy drops. |
| Cost creep from frames and fast windows | Spend on gateway keys | Subscriptions first, novelty skip, frame caps, hard session budgets. |
| Commentary that is wrong or overconfident | Erick acts on a bad call | Claim cards need a reason, and "plausible" is the default when unsure. Sources are shown when present. The summary model can correct live calls. |
| Talking over the video | Annoying, people turn it off | Quiet mode, polite announcements, comments only when there is something to say. |
| PHI or client data in a typed question | Data leaves the Mac | Refusal checks before any call, HIPAA mode, and client matching in code. |
| Private Bot sessions leaking into work views | Breaks the privacy promise | Session is a thread under existing Private Bot visibility rules; e2e test A12. |
| Copyright in stored transcripts | Storing other people's words in Nexus | Store notes and short excerpts only; full transcript stays local (decision 9). |
| iOS app audio capture prompt | People decline it | Fall back to owned captions, pasted transcript or metadata mode on iOS. |
| Model registry not finished | Wrong model picked | Watch-Along waits on the registry PR, or uses the current tier ladder with a Mezcal floor for the summary. |

---

## Release rule

- Every macOS build is signed with Atomic's Developer ID, notarized and stapled by Apple, and
  published to the update feed (`pnpm release:mac`, then `pnpm release:promote` after testing). No
  local-only or unnotarized build is handed to anyone.
- iOS builds go through TestFlight.
- Windows builds follow the Atomic Windows release steps.
- After each release: the first-hour production checks from Spec to Ship, run on the live build.

## Next steps after Erick's review

1. Done Oct 7, 2026: Erick answered all twelve open questions.
2. Done: the spec lives in `docs/chibitek/watch-along/spec.md` and the plan in `plan.md`, with
   the dependency on the model registry PR.
3. Engineering runs M0 (results in `m0-spike.md`), then builds the MVP under the Spec to Ship
   build loop once Erick has read the M0 results.
