// Watch-Along types and pure rules shared by the server, the desktop renderer
// and later iOS (docs/chibitek/watch-along/spec.md, "Data model"). No I/O.

/** A YouTube video id: eleven URL-safe base64 characters. */
export const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === "string" && YOUTUBE_VIDEO_ID.test(value);
}

/** Longest start offset a link may carry: 24 hours, past any real video. */
export const MAX_START_S = 24 * 60 * 60;

/** The thread kind for a Watch-Along session. A session is a thread, so
 * search, export, retention and Private Bot visibility work unchanged. */
export const WATCH_THREAD_KIND = "watch";
export type ThreadKind = typeof WATCH_THREAD_KIND;

/** Which video a watch thread plays, and where it starts. */
export interface WatchVideoRef {
  videoId: string;
  /** Whole seconds from the start of the video. */
  startS: number;
}

/** A WatchVideoRef from untrusted input, or null. */
export function watchVideoRef(value: unknown): WatchVideoRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { videoId, startS } = value as { videoId?: unknown; startS?: unknown };
  if (!isYouTubeVideoId(videoId)) return null;
  if (typeof startS !== "number" || !Number.isInteger(startS) || startS < 0 || startS > MAX_START_S) return null;
  return { videoId, startS };
}

export type WatchTranscriptSource = "owned-captions" | "public-transcript" | "on-device" | "pasted" | "none";

/** What a detector found in the video (spec, "Data model"). One chip per
 * item: `value` is normalized, so a repo said aloud and listed in the
 * description is one detection. */
export type WatchDetectionKind = "github-repo" | "url" | "command" | "cve" | "product" | "number-claim";

export interface WatchDetection {
  kind: WatchDetectionKind;
  /** owner/repo, host/path, CVE-YYYY-NNNN, the product's name, the command
   * or the claim sentence. */
  value: string;
  /** Video time of the first mention; 0 for the description. */
  atMs: number;
  from: "transcript" | "description" | "chapters";
}

/** The lens a session watches through (spec decisions 3 and 11). The MVP
 * ships the generic Learner lens only; Skeptic, Builder, Security and
 * Marketer come in v2, and Morpheus with the Private Bot persona. */
export const WATCH_LENSES = ["learner"] as const;
export type WatchLens = typeof WATCH_LENSES[number];
export const DEFAULT_WATCH_LENS: WatchLens = "learner";

export type WatchVerdict = "solid" | "plausible" | "nonsense";

/** A claim card, validated in code before it is shown: the quote is in the
 * transcript, the verdict is one of three words and there is a reason. */
export interface WatchClaim {
  quote: string;
  verdict: WatchVerdict;
  reason: string;
}

/** Watch-Along metadata on a thread message (spec, "Thread reuse"): the
 * video second it is about, so the feed can seek to it. */
export interface WatchMessageMeta {
  /** One per model call; every message that call wrote carries it. */
  callId: string;
  kind: "comment" | "answer" | "summary";
  atMs: number;
  windowStartMs?: number;
  windowEndMs?: number;
  /** Set once code has validated the reply. The feed shows a comment or a
   * summary only with this set; one that fails validation is never shown. */
  shown?: boolean;
  claim?: WatchClaim;
  /** A question: whether the frame on screen went with it, and if not why
   * (no model that reads images was free, the frame budget is used, or the
   * frame could not be captured). */
  frame?: WatchFrameOutcome;
}

export type WatchFrameOutcome = "sent" | "no-model" | "budget" | "unavailable";

export interface WatchBudgetState {
  used: { liveCalls: number; frames: number; summaries: number };
  limits: { liveCalls: number; frames: number; summaries: number };
  warn: boolean;
  liveExhausted: boolean;
}

/** What the watch view shows around the feed, answered on every playhead
 * report. Counts and detections only, never transcript text. */
export interface WatchLiveState {
  transcript: { source: WatchTranscriptSource; label: string };
  detections: WatchDetection[];
  budget: WatchBudgetState;
  /** Why commentary stopped: the budget ran out, or HIPAA mode. */
  stopped?: "budget" | "hipaa";
  hipaa: boolean;
  /** A comment is being written now. */
  commenting: boolean;
  /** Video ranges the person jumped over, for the catch-up summary. */
  skipped: Array<[number, number]>;
  /** The end-of-video summary, once the video ended or the person wrapped up. */
  summary?: WatchSummaryState;
}

export interface WatchSummaryState {
  /** off: HIPAA mode or the summary budget is used. */
  status: "writing" | "done" | "failed" | "off";
  /** Where the session record went: saved to Nexus (queued in the outbox),
   * or why not. */
  nexus?: "saved" | "off" | "not-connected" | "not-saved";
}

/** "3:05" or "1:02:09". */
export function formatVideoTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}
