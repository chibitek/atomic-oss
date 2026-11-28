// A Watch-Along session's transcript (plan Task 8). Picks the transcript
// through the provider registry with the kill switches read before each
// provider and before the app client path, keeps the segments in memory for
// the session, and counts what happened. Never logs transcript text. No
// model calls.
import type { WatchTranscriptSource } from "../../shared/watch-along.ts";
import type { SpeechFailure } from "./on-device-speech.ts";
import {
  appClientEnabled, resolveTranscript, sourceEnabled, type KillSwitchInputs, type ResolveOutcome, type TranscriptPolicy,
  type TranscriptProvider, type TranscriptRequest, type TranscriptSegment, type TranscriptSourceId,
} from "./transcript-sources.ts";

/** The line the session header shows for each source (spec, "Transcript sources"). */
export const SOURCE_LABELS: Readonly<Record<WatchTranscriptSource, string>> = Object.freeze({
  "owned-captions": "Captions from your channel",
  "public-transcript": "Transcript from the YouTube page",
  "on-device": "Transcript from speech recognition on this Mac",
  pasted: "Transcript you pasted",
  none: "No transcript for this video, so comments are limited.",
});

type AttemptOutcome = ResolveOutcome["attempts"][number]["outcome"];

/** Counts only, never content (spec, "Telemetry"). */
export class TranscriptCounts {
  private sessions = 0;
  private readonly bySource: Partial<Record<WatchTranscriptSource, number>> = {};
  private readonly attempts: Partial<Record<TranscriptSourceId, Partial<Record<AttemptOutcome, number>>>> = {};
  private readonly speechFailures: Partial<Record<SpeechFailure, number>> = {};

  record(outcome: Pick<ResolveOutcome, "source" | "attempts">): void {
    this.sessions += 1;
    this.bySource[outcome.source] = (this.bySource[outcome.source] ?? 0) + 1;
    for (const attempt of outcome.attempts) {
      const row = (this.attempts[attempt.id] ??= {});
      row[attempt.outcome] = (row[attempt.outcome] ?? 0) + 1;
    }
  }

  /** On-device speech stopped during a session (spec, "Telemetry": speech
   * engine failures). */
  recordSpeechFailure(reason: SpeechFailure): void {
    this.speechFailures[reason] = (this.speechFailures[reason] ?? 0) + 1;
  }

  snapshot() {
    return { sessions: this.sessions, bySource: { ...this.bySource }, attempts: structuredClone(this.attempts), speechFailures: { ...this.speechFailures } };
  }
}

export interface TranscriptSessionDeps {
  /** HIPAA mode and Chibitek sign-in, read at the start of the session. */
  policy(): TranscriptPolicy;
  /** Settings, managed preference and remote flag, read before each provider. */
  inputs(): KillSwitchInputs;
  /** Fetch the remote flag document when its cache is stale. Never throws. */
  refreshRemote(): Promise<void>;
  /** The providers for one session; `allowAppClient` is read just before the
   * public provider's app client path. */
  providers(allowAppClient: () => boolean): TranscriptProvider[];
  counts: TranscriptCounts;
}

export interface SessionTranscript {
  source: WatchTranscriptSource;
  label: string;
  segments: TranscriptSegment[];
  attempts: ResolveOutcome["attempts"];
}

export async function startTranscript(deps: TranscriptSessionDeps, request: TranscriptRequest): Promise<SessionTranscript> {
  const policy = deps.policy();
  // The remote flag only turns things off, so it is fetched only when the
  // public page could run without it (never in HIPAA mode).
  if (sourceEnabled("public-transcript", { ...deps.inputs(), remote: {} }, policy)) await deps.refreshRemote();
  const providers = deps.providers(() => appClientEnabled(deps.inputs(), deps.policy()));
  const outcome = await resolveTranscript(providers, request, deps.inputs, policy);
  deps.counts.record(outcome);
  return { source: outcome.source, label: SOURCE_LABELS[outcome.source], segments: outcome.result?.segments ?? [], attempts: outcome.attempts };
}

/** About eight hours of speech at one segment every few seconds. */
const MAX_SESSION_SEGMENTS = 10_000;

function mostlyOverlaps(a: TranscriptSegment, b: TranscriptSegment): boolean {
  const overlap = Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);
  const shorter = Math.max(1, Math.min(a.endMs - a.startMs, b.endMs - b.startMs));
  return overlap * 2 > shorter || (a.startMs === b.startMs && a.endMs === b.endMs);
}

/** Transcripts of open sessions, in memory only, newest last. The full
 * transcript stays on the Mac (decision 9) and goes away with the server. */
export class SessionTranscripts {
  private readonly byThread = new Map<string, { videoId: string; transcript: SessionTranscript }>();
  private readonly limit: number;

  constructor(limit = 8) {
    this.limit = limit;
  }

  set(threadId: string, videoId: string, transcript: SessionTranscript): void {
    this.byThread.delete(threadId);
    this.byThread.set(threadId, { videoId, transcript });
    while (this.byThread.size > this.limit) this.byThread.delete(this.byThread.keys().next().value!);
  }

  get(threadId: string, videoId: string): SessionTranscript | null {
    const entry = this.byThread.get(threadId);
    return entry && entry.videoId === videoId ? entry.transcript : null;
  }

  /** Add segments heard on the Mac to an on-device session, in video order.
   * A new segment replaces any it mostly overlaps, since seeking back hears
   * the same stretch again. Returns how many the session now holds, or null
   * when the thread has no on-device session for this video. */
  appendLive(threadId: string, videoId: string, segments: readonly TranscriptSegment[]): number | null {
    const transcript = this.get(threadId, videoId);
    if (!transcript || transcript.source !== "on-device") return null;
    let merged = transcript.segments;
    for (const segment of segments) {
      merged = merged.filter((kept) => !mostlyOverlaps(kept, segment));
      merged.push({ ...segment });
    }
    merged.sort((a, b) => a.startMs - b.startMs);
    transcript.segments = merged.length > MAX_SESSION_SEGMENTS ? merged.slice(-MAX_SESSION_SEGMENTS) : merged;
    return transcript.segments.length;
  }
}
