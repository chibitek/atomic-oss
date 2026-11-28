// A watch thread's transcript, renderer side (spec, "Transcript sources").
// Asks the server which source the session uses, saying whether this
// computer can hear the player. When that source is on-device speech, it
// starts Atomic Dictation's listener, turns each phrase's wall-clock time
// into a second of video through the player timeline, and sends the text to
// the server in small batches. Plain code with its I/O passed in, so tests
// drive it with a fake bridge, player and server.
import type { WatchTranscriptSource } from "../../../shared/watch-along";
import { PlayerTimeline } from "@/lib/watch-timeline";

/** One line under the player besides the source label, or none. */
export type TranscriptNotice = "first-use" | "not-hearing" | "model-missing" | "stopped" | "switched-off" | null;

export interface TranscriptView {
  source: WatchTranscriptSource | "loading" | "failed";
  notice: TranscriptNotice;
}

type Bridge = Pick<NonNullable<Window["ogb"]>, "watchAudioSupport" | "watchAudioStart" | "watchAudioStop" | "onWatchAudio">;

export interface WatchTranscriptDeps {
  bridge: Bridge | undefined;
  post(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }>;
  player(): { currentTime(): number; playbackRate(): number; playing(): boolean } | null;
  now(): number;
  every(ms: number, run: () => void): () => void;
  firstUseSeen(): boolean;
  markFirstUseSeen(): void;
  onChange(view: TranscriptView): void;
}

/** How often the player is sampled for the timeline. */
export const SAMPLE_MS = 250;
/** Seconds of playing video with nothing heard before the session says so. */
export const NOT_HEARING_MS = 20_000;
const BATCH = 50;
/** Reasons the server counts (server/watch-along/on-device-speech.ts). */
const FAILURES = new Set(["unsupported", "model-missing", "no-audio", "engine-failed", "helper-exited"]);

export class WatchTranscript {
  private view: TranscriptView = { source: "loading", notice: null };
  private readonly timeline = new PlayerTimeline();
  private pending: Array<{ startMs: number; endMs: number; text: string }> = [];
  private sending = false;
  private listening = false;
  private heard = false;
  private playingMs = 0;
  private lastSampleMs: number | null = null;
  private reportedSilence = false;
  private closed = false;
  private stopTimer: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly thread: { botId: string; threadId: string };
  private readonly deps: WatchTranscriptDeps;

  constructor(thread: { botId: string; threadId: string }, deps: WatchTranscriptDeps) {
    this.thread = thread;
    this.deps = deps;
  }

  current(): TranscriptView {
    return this.view;
  }

  async open(): Promise<void> {
    const support = await this.deps.bridge?.watchAudioSupport?.().catch(() => undefined);
    let answer;
    try {
      answer = await this.deps.post("/api/watch-along/transcript", { ...this.thread, onDevice: support === "ok" });
    } catch {
      answer = null;
    }
    if (this.closed) return;
    if (!answer || answer.status !== 200 || typeof answer.body.source !== "string") return this.set({ source: "failed", notice: null });
    const source = answer.body.source as WatchTranscriptSource;
    this.set({ source, notice: null });
    if (source !== "on-device") return;
    if (this.deps.firstUseSeen()) await this.listen();
    else this.set({ ...this.view, notice: "first-use" });
  }

  /** Start hearing the player. The first time, macOS asks to allow Atomic
   * Dictation to record app audio; the first-use notice says so beforehand. */
  async listen(): Promise<void> {
    const bridge = this.deps.bridge;
    if (this.closed || this.listening || !bridge?.watchAudioStart || !bridge.onWatchAudio) return;
    this.deps.markFirstUseSeen();
    this.listening = true;
    this.heard = false;
    this.playingMs = 0;
    this.lastSampleMs = null;
    this.unsubscribe = bridge.onWatchAudio((message) => this.receive(message));
    this.stopTimer = this.deps.every(SAMPLE_MS, () => this.sample());
    this.sample();
    const started = await bridge.watchAudioStart().catch(() => "helper-failed" as const);
    if (started !== "ok") this.end("engine-failed", "stopped");
    else this.set({ ...this.view, notice: null });
  }

  /** Stop and start again, after the person allowed the permission. */
  async retry(): Promise<void> {
    this.release();
    void this.deps.bridge?.watchAudioStop?.();
    await this.listen();
  }

  close(): void {
    this.closed = true;
    if (this.listening) void this.deps.bridge?.watchAudioStop?.();
    this.release();
    void this.flush();
  }

  private release(): void {
    this.listening = false;
    this.stopTimer?.();
    this.stopTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private set(view: TranscriptView): void {
    this.view = view;
    if (!this.closed) this.deps.onChange(view);
  }

  private sample(): void {
    const player = this.deps.player();
    if (!player) return;
    const playing = player.playing();
    const now = this.deps.now();
    const since = this.lastSampleMs === null ? 0 : now - this.lastSampleMs;
    this.lastSampleMs = now;
    this.timeline.record({ wallMs: now, videoS: player.currentTime(), rate: player.playbackRate(), playing });
    if (!playing || this.heard || !this.listening) return;
    this.playingMs += since;
    if (this.playingMs >= NOT_HEARING_MS && !this.reportedSilence) {
      this.reportedSilence = true;
      this.set({ ...this.view, notice: "not-hearing" });
      void this.deps.post("/api/watch-along/live-transcript", { ...this.thread, failure: "no-audio" }).catch(() => undefined);
    }
  }

  private receive(message: WatchAudioMessage): void {
    if (!this.listening) return;
    if (message.type === "heard") {
      this.heard = true;
      if (this.view.notice === "not-hearing") this.set({ ...this.view, notice: null });
    } else if (message.type === "segment") {
      const startMs = this.timeline.videoMsAt(message.startWallMs);
      const endMs = this.timeline.videoMsAt(message.endWallMs);
      if (startMs === null || endMs === null) return;
      this.pending.push({ startMs, endMs: Math.max(startMs, endMs), text: message.text });
      void this.flush();
    } else if (message.type === "end") {
      this.end(message.reason, message.reason === "model-missing" ? "model-missing" : "stopped");
    }
  }

  private end(reason: string, notice: TranscriptNotice): void {
    this.release();
    if (reason === "replaced") return;
    this.set({ ...this.view, notice });
    const failure = FAILURES.has(reason) ? reason : "engine-failed";
    void this.deps.post("/api/watch-along/live-transcript", { ...this.thread, failure }).catch(() => undefined);
  }

  private async flush(): Promise<void> {
    if (this.sending || !this.pending.length) return;
    this.sending = true;
    try {
      while (this.pending.length) {
        const batch = this.pending.splice(0, BATCH);
        const answer = await this.deps.post("/api/watch-along/live-transcript", { ...this.thread, segments: batch }).catch(() => null);
        if (answer?.status === 409) {
          this.pending = [];
          if (this.listening) void this.deps.bridge?.watchAudioStop?.();
          this.release();
          this.set({ ...this.view, notice: answer.body.stop === "switched-off" ? "switched-off" : "stopped" });
        }
      }
    } finally {
      this.sending = false;
    }
  }
}
