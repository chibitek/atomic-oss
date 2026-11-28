// The pasted transcript provider (spec, "Transcript sources", item 4): the
// person supplies the transcript, as YouTube's own "Show transcript" panel
// copies it (a time on its own line or at the start of a line, then the
// words). Kill switch id `pastedTranscript`. No network, no model.
import type { TranscriptProvider, TranscriptSegment } from "./transcript-sources.ts";

export const PASTED_MAX_CHARS = 2_000_000;
const LAST_SEGMENT_MS = 4_000;

const TIME = /^\s*\[?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\]?\s*(?:[-–:]\s*)?/;

function timeMs(stamp: string): number {
  return stamp.split(":").map(Number).reduce((total, part) => total * 60 + part, 0) * 1000;
}

/** Segments from pasted text, or null when it carries no times (windows are
 * cut by video time, so untimed text cannot be followed). */
export function parsePastedTranscript(text: string): TranscriptSegment[] | null {
  if (!text.trim() || text.length > PASTED_MAX_CHARS) return null;
  const lines: Array<{ startMs: number; text: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = TIME.exec(raw);
    if (match) {
      lines.push({ startMs: timeMs(match[1]!), text: raw.slice(match[0].length).trim() });
    } else if (raw.trim() && lines.length) {
      const last = lines.at(-1)!;
      last.text = `${last.text} ${raw.trim()}`.trim();
    }
  }
  const timed = lines.filter((line) => line.text).toSorted((a, b) => a.startMs - b.startMs);
  if (!timed.length) return null;
  return timed.map((line, i) => ({
    startMs: line.startMs,
    endMs: Math.max(line.startMs, timed[i + 1]?.startMs ?? line.startMs + LAST_SEGMENT_MS),
    text: line.text,
  }));
}

export function pastedTranscriptProvider(segments: readonly TranscriptSegment[] | null): TranscriptProvider {
  return {
    id: "pasted",
    available: () => Boolean(segments?.length),
    fetch: async () => (segments?.length ? { source: "pasted", segments: [...segments] } : null),
  };
}
