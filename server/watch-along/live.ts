// A Watch-Along session's live commentary (plan Task 12). Follows the
// playhead, cuts due windows, runs the detectors and the novelty skip, holds
// the budget, and asks the bot for one comment per window with something new,
// through the bot's own turn on the watch thread. Everything here is code;
// the one model call is behind `deps.runComment`.
import type {
  WatchClaim, WatchDetection, WatchLens, WatchLiveState, WatchMessageMeta, WatchSummaryState, WatchTranscriptSource,
} from "../../shared/watch-along.ts";
import { SessionBudget, type WatchBudgetLimits } from "./budget.ts";
import { checkComment } from "./claims.ts";
import { DetectionSet, detectInSegments } from "./detect.ts";
import { novelty } from "./novelty.ts";
import type { WatchModelGate } from "./privacy.ts";
import { livePrompt, runningNotes } from "./prompts.ts";
import type { TranscriptSegment } from "./transcript-sources.ts";
import { cutWindows, mergeWindows, WindowClock, type PlayheadReport, type WatchWindow } from "./windows.ts";

/** A message a commentary turn wrote, as the store has it. */
export interface WatchTurnMessage {
  id: string;
  role: "bot" | "user";
  kind: string;
  text?: string;
}

export interface LiveDeps {
  now(): number;
  /** HIPAA mode, read before every call. */
  gate(): WatchModelGate;
  /** The watch thread already has a turn running (the person's question). */
  threadBusy(): boolean;
  /** Run one hidden-prompt turn on the watch thread. Resolves, once the turn
   * has settled, with the messages it wrote (each stamped with `meta`);
   * rejects when the turn could not start. */
  runComment(prompt: string, meta: WatchMessageMeta): Promise<WatchTurnMessage[]>;
  /** Show a validated comment: its final text and metadata. */
  show(messageId: string, text: string, meta: WatchMessageMeta): void;
  newId(): string;
}

export interface LiveSessionInit {
  videoId: string;
  lens: WatchLens;
  /** The thread's transcript as it is now (SessionTranscripts): null until
   * the renderer has started it, and growing while on-device speech adds
   * segments (SessionTranscripts.appendLive). Read on every report. */
  transcript(): { source: WatchTranscriptSource; label: string; segments: readonly TranscriptSegment[] } | null;
  limits: WatchBudgetLimits;
}

const NO_SEGMENTS: readonly TranscriptSegment[] = Object.freeze([]);

/** A turn that never reports back is let go after this long, so one lost
 * settle cannot stop the commentary for the rest of the video. */
const CALL_TIMEOUT_MS = 3 * 60_000;
const NOVELTY_LOOKBACK = 2;

export class WatchLiveSession {
  private readonly init: LiveSessionInit;
  private readonly deps: LiveDeps;
  private readonly clock: WindowClock;
  private readonly detections = new DetectionSet();
  private readonly budget: SessionBudget;
  private readonly recent: string[] = [];
  private readonly notes: Array<{ atMs: number; text: string; claim?: WatchClaim }> = [];
  private summary: WatchSummaryState | undefined;
  private pending: WatchWindow[] = [];
  private segmentsSeen: readonly TranscriptSegment[] | null = null;
  private playing = false;
  private inFlightSince: number | null = null;
  private stopped: WatchLiveState["stopped"];
  private readonly counts = { windows: 0, skippedNovelty: 0, comments: 0, dropped: 0 };

  constructor(init: LiveSessionInit, deps: LiveDeps) {
    this.init = init;
    this.deps = deps;
    this.clock = new WindowClock([]);
    this.refreshWindows();
    this.budget = new SessionBudget(init.limits);
  }

  /** A playhead report from the player. Windows watched through are checked
   * now; a comment starts when one is due and nothing stops it. */
  report(playhead: Omit<PlayheadReport, "wallMs">): WatchLiveState {
    this.playing = playhead.playing && !this.summary;
    this.refreshWindows();
    for (const window of this.clock.report({ ...playhead, wallMs: this.deps.now() }).due) this.consider(window);
    this.pump();
    return this.state();
  }

  state(): WatchLiveState {
    const snapshot = this.budget.snapshot();
    const gate = this.deps.gate();
    const transcript = this.init.transcript();
    return {
      transcript: { source: transcript?.source ?? "none", label: transcript?.label ?? "" },
      detections: this.detections.list(),
      budget: {
        used: { ...snapshot.used },
        limits: { liveCalls: snapshot.limits.liveCalls, frames: snapshot.limits.frames, summaries: snapshot.limits.summaries },
        warn: snapshot.warn,
        liveExhausted: snapshot.liveExhausted,
      },
      ...(gate.hipaa ? { stopped: "hipaa" as const } : this.stopped ? { stopped: this.stopped } : {}),
      hipaa: gate.hipaa,
      commenting: this.inFlightSince !== null,
      skipped: this.clock.skipped(),
      ...(this.summary ? { summary: { ...this.summary } } : {}),
    };
  }

  /** Start the end-of-video summary once: false when it has already begun,
   * so a second end event writes nothing again (A7). Commentary stops. */
  beginSummary(): boolean {
    if (this.summary) return false;
    this.summary = { status: "writing" };
    this.playing = false;
    this.pending = [];
    return true;
  }

  finishSummary(summary: WatchSummaryState): void {
    this.summary = { ...summary };
  }

  /** Counts only, for telemetry. */
  telemetry() {
    return { ...this.counts, budget: this.budget.snapshot().used };
  }

  detectionList(): WatchDetection[] {
    return this.detections.list();
  }

  /** The comments shown so far, oldest first (for the summary). */
  comments(): Array<{ atMs: number; text: string; claim?: WatchClaim }> {
    return this.notes.map((note) => ({ ...note }));
  }

  watchedRanges(): Array<[number, number]> {
    return this.clock.watched();
  }

  /** The budget, for the frame and summary counters. */
  budgetHandle(): SessionBudget {
    return this.budget;
  }

  /** Re-cut the windows when the transcript arrived or grew. A live source
   * keeps its last, short window open until more is heard. */
  private refreshWindows(): void {
    const transcript = this.init.transcript();
    const segments = transcript?.segments ?? NO_SEGMENTS;
    if (segments === this.segmentsSeen) return;
    this.segmentsSeen = segments;
    this.clock.setWindows(cutWindows(segments, { final: transcript?.source !== "on-device" }));
  }

  private consider(window: WatchWindow): void {
    this.counts.windows += 1;
    const added = this.detections.add(detectInSegments(window.segments));
    const verdict = novelty(window.text, this.recent.slice(-NOVELTY_LOOKBACK), { force: added.length > 0 });
    this.recent.push(window.text);
    if (this.recent.length > NOVELTY_LOOKBACK) this.recent.shift();
    if (!verdict.novel) {
      this.counts.skippedNovelty += 1;
      return;
    }
    this.pending.push(window);
  }

  private pump(): void {
    const now = this.deps.now();
    if (this.inFlightSince !== null && now - this.inFlightSince > CALL_TIMEOUT_MS) this.inFlightSince = null;
    // Pausing the video stops all calls (spec, "Cost controls").
    if (!this.pending.length || !this.playing || this.inFlightSince !== null || this.stopped) return;
    if (!this.deps.gate().models) {
      this.pending = [];
      return;
    }
    if (this.deps.threadBusy()) return;
    const check = this.budget.check("live", now);
    if (!check.ok && check.reason === "cap") {
      this.stopped = "budget";
      this.pending = [];
      return;
    }
    // Over the per-minute cap: the windows wait and go out together, wider.
    if (!check.ok) return;
    const window = this.pending.length > 1 ? mergeWindows(this.pending) : this.pending[0]!;
    this.pending = [];
    this.budget.spend("live", now);
    this.inFlightSince = now;
    const meta: WatchMessageMeta = {
      callId: this.deps.newId(), kind: "comment", atMs: window.startMs, windowStartMs: window.startMs, windowEndMs: window.endMs,
    };
    // Model call: judging what a spoken passage means for the viewer needs
    // language reasoning; windows, detections, novelty and budget are code.
    const prompt = livePrompt({
      videoId: this.init.videoId,
      lens: this.init.lens,
      window,
      notes: runningNotes(this.notes),
      detections: this.detections.list(),
    });
    this.deps.runComment(prompt, meta)
      .then((messages) => this.settle(messages, meta, window.text))
      .catch(() => this.budget.refund("live", now))
      .finally(() => {
        // A call let go at the timeout may settle while a newer one runs.
        if (this.inFlightSince === now) this.inFlightSince = null;
        this.pump();
      });
  }

  private settle(messages: readonly WatchTurnMessage[], meta: WatchMessageMeta, transcript: string): void {
    const reply = messages.findLast((message) => message.role === "bot" && message.kind === "text" && message.text?.trim());
    const verdict = reply?.text ? checkComment(reply.text, transcript) : { kind: "invalid" as const };
    if (!reply || verdict.kind !== "comment") {
      this.counts.dropped += 1;
      return;
    }
    this.counts.comments += 1;
    this.notes.push({ atMs: meta.atMs, text: verdict.text, ...(verdict.claim ? { claim: verdict.claim } : {}) });
    this.deps.show(reply.id, verdict.text, { ...meta, shown: true, ...(verdict.claim ? { claim: verdict.claim } : {}) });
  }
}
