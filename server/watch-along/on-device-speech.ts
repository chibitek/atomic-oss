// Watch-Along's on-device speech source (spec, "Transcript sources", item 3).
// The desktop hears the video's own sound through Atomic Dictation's speech
// engines and sends timestamped text while the video plays, so this provider
// answers "live" with no segments up front. The audio never reaches the
// server or the disk; only the recognised text does, and it stays in memory
// for the session like any other transcript. No model calls.
import { MAX_START_S } from "../../shared/watch-along.ts";
import type { TranscriptProvider, TranscriptSegment } from "./transcript-sources.ts";

/** Why the desktop stopped hearing the video, for counts-only telemetry.
 * "no-audio" covers a tap that heard only silence while the video played,
 * which is what macOS gives when its system audio permission is refused. */
export const SPEECH_FAILURES = [
  "unsupported",
  "model-missing",
  "no-audio",
  "engine-failed",
  "helper-exited",
] as const;
export type SpeechFailure = typeof SPEECH_FAILURES[number];

export function isSpeechFailure(value: unknown): value is SpeechFailure {
  return typeof value === "string" && (SPEECH_FAILURES as readonly string[]).includes(value);
}

/** The most segments one request may carry, and the longest text in one. */
export const MAX_LIVE_SEGMENTS = 50;
export const MAX_LIVE_TEXT = 2_000;
const MAX_VIDEO_MS = MAX_START_S * 1_000;

/** Segments from untrusted input: whole milliseconds inside a video, end at
 * or after start, and some text. Anything else in the batch refuses it all. */
export function liveSegments(value: unknown): TranscriptSegment[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_LIVE_SEGMENTS) return null;
  const segments: TranscriptSegment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const { startMs, endMs, text } = item as Record<string, unknown>;
    if (!Number.isInteger(startMs) || !Number.isInteger(endMs)) return null;
    if ((startMs as number) < 0 || (endMs as number) < (startMs as number) || (endMs as number) > MAX_VIDEO_MS) return null;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_LIVE_TEXT) return null;
    segments.push({ startMs: startMs as number, endMs: endMs as number, text: text.trim() });
  }
  return segments;
}

/** The provider for one session. `capable` is the desktop's own answer to
 * "can this Mac hear the player" (Apple silicon, macOS 14.2 or later, Atomic
 * Dictation present); a browser or Windows says no, and the session goes on
 * to the next source or metadata mode. */
export function onDeviceSpeechProvider(capable: boolean): TranscriptProvider {
  return {
    id: "on-device",
    available: () => capable,
    fetch: async () => ({ source: "on-device", segments: [], live: true }),
  };
}
