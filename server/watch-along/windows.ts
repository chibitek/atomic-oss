// Watch-Along comment windows (spec, "The AI and code boundary"): the
// transcript is cut into 20 to 30 s windows by video time, and a window is
// due once the person has watched past its end. Video time, not wall time,
// so 2x playback closes windows twice as often and 0.5x half as often; the
// budget (budget.ts) caps calls per wall-clock minute. Pure code.
import type { TranscriptSegment } from "./transcript-sources.ts";

export const WINDOW_MIN_MS = 20_000;
export const WINDOW_TARGET_MS = 25_000;
export const WINDOW_MAX_MS = 30_000;

export interface WatchWindow {
  index: number;
  startMs: number;
  endMs: number;
  segments: TranscriptSegment[];
  text: string;
}

export interface WindowOptions {
  minMs?: number;
  targetMs?: number;
  maxMs?: number;
  /** False while a live source is still adding segments: a trailing window
   * shorter than the target stays open. */
  final?: boolean;
}

const SENTENCE_END = /[.!?]["')\]]?\s*$/;

function windowOf(index: number, segments: TranscriptSegment[]): WatchWindow {
  return {
    index,
    startMs: segments[0]!.startMs,
    endMs: Math.max(...segments.map((segment) => segment.endMs)),
    segments,
    text: segments.map((segment) => segment.text.trim()).filter(Boolean).join(" "),
  };
}

/** Cut segments into windows. A window closes at a sentence end once it is
 * past the target, at the last segment that keeps it within the maximum once
 * it is past the minimum, or at a silence that would stretch it past the
 * maximum. A single segment longer than the maximum is a window of its own. */
export function cutWindows(segments: readonly TranscriptSegment[], options: WindowOptions = {}): WatchWindow[] {
  const minMs = options.minMs ?? WINDOW_MIN_MS;
  const targetMs = options.targetMs ?? WINDOW_TARGET_MS;
  const maxMs = options.maxMs ?? WINDOW_MAX_MS;
  const sorted = segments.filter((segment) => segment.endMs >= segment.startMs).toSorted((a, b) => a.startMs - b.startMs);
  const windows: WatchWindow[] = [];
  let current: TranscriptSegment[] = [];
  const close = () => {
    if (current.length) windows.push(windowOf(windows.length, current));
    current = [];
  };
  for (let i = 0; i < sorted.length; i += 1) {
    const segment = sorted[i]!;
    if (current.length && segment.endMs - current[0]!.startMs > maxMs) close();
    current.push(segment);
    const length = segment.endMs - current[0]!.startMs;
    const next = sorted[i + 1];
    if (length >= maxMs) close();
    else if (length >= targetMs && SENTENCE_END.test(segment.text)) close();
    else if (length >= minMs && next && next.endMs - current[0]!.startMs > maxMs) close();
  }
  if (current.length) {
    const length = current.at(-1)!.endMs - current[0]!.startMs;
    if (options.final !== false || length >= targetMs) close();
  }
  return windows;
}

/** Join consecutive windows into one, for a window the budget held back
 * (spec, "Faster playback": windows widen when the call cap is near). */
export function mergeWindows(windows: readonly WatchWindow[]): WatchWindow {
  return windowOf(windows[0]!.index, windows.flatMap((window) => window.segments));
}

/** Ranges are [startMs, endMs] of video time. */
export type Range = [number, number];

/** Add a range to a sorted, non-overlapping list, merging what touches. */
export function addRange(ranges: readonly Range[], next: Range): Range[] {
  if (next[1] <= next[0]) return [...ranges];
  const all = [...ranges, next].toSorted((a, b) => a[0] - b[0]);
  const merged: Range[] = [];
  for (const range of all) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

function covered(ranges: readonly Range[], start: number, end: number): number {
  let total = 0;
  for (const [a, b] of ranges) total += Math.max(0, Math.min(b, end) - Math.max(a, start));
  return total;
}

/** How far the playhead may move between two reports at the reported rate
 * and still count as watching rather than a seek. */
const SEEK_SLACK_MS = 2_500;
/** A window counts as watched when at least half of it was played. */
const WATCHED_SHARE = 0.5;

export interface PlayheadReport {
  /** Video time, from the player's getCurrentTime. */
  positionMs: number;
  /** Wall clock when the position was read. */
  wallMs: number;
  /** Playback rate, 0.25 to 2. */
  rate: number;
  playing: boolean;
}

export interface ClockStep {
  /** Windows watched through since the last report, oldest first. Each is
   * returned once, and never again after a seek back. */
  due: WatchWindow[];
  /** Windows the person jumped over, for the catch-up summary. */
  skipped: WatchWindow[];
}

/** Follows the playhead and says which windows are due. Seeking back does
 * not repeat a window; seeking forward marks the jumped part skipped. */
export class WindowClock {
  private windows: WatchWindow[];
  private readonly settled = new Set<number>();
  private last: PlayheadReport | null = null;
  private watchedRanges: Range[] = [];
  private skippedRanges: Range[] = [];

  constructor(windows: readonly WatchWindow[]) {
    this.windows = [...windows];
  }

  /** Replace the windows (a live source added segments). Windows already
   * returned keep their index and are not returned again. */
  setWindows(windows: readonly WatchWindow[]): void {
    this.windows = [...windows];
  }

  watched(): Range[] {
    return this.watchedRanges.map(([a, b]) => [a, b]);
  }

  skipped(): Range[] {
    return this.skippedRanges.map(([a, b]) => [a, b]);
  }

  report(next: PlayheadReport): ClockStep {
    const previous = this.last;
    this.last = { ...next };
    if (!previous) {
      // Where the session starts (a link with a start time) is not a skip.
      for (const window of this.windows) if (window.endMs <= next.positionMs) this.settled.add(window.index);
      return { due: [], skipped: [] };
    }
    const moved = next.positionMs - previous.positionMs;
    if (moved > 0) {
      const elapsed = Math.max(0, next.wallMs - previous.wallMs);
      const expected = previous.playing || next.playing ? elapsed * Math.max(previous.rate, next.rate) : 0;
      const range: Range = [previous.positionMs, next.positionMs];
      if (moved <= expected + SEEK_SLACK_MS) this.watchedRanges = addRange(this.watchedRanges, range);
      else this.skippedRanges = addRange(this.skippedRanges, range);
    }
    const due: WatchWindow[] = [];
    const skipped: WatchWindow[] = [];
    for (const window of this.windows) {
      if (this.settled.has(window.index) || window.endMs > next.positionMs) continue;
      this.settled.add(window.index);
      const length = Math.max(1, window.endMs - window.startMs);
      (covered(this.watchedRanges, window.startMs, window.endMs) / length >= WATCHED_SHARE ? due : skipped).push(window);
    }
    return { due, skipped };
  }
}
