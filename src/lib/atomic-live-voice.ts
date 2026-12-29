// Hands-free voice for Atomic Live (docs/atomic-live.md): the person talks and the
// request runs, with no keyboard. Atomic's own on-device speech helper
// (electron/speech.mjs, the same one voice calls use) listens, ends a turn
// after a short silence (its built-in endpointer is the voice activity
// detection) and returns the words; this controller submits each turn and
// opens the mic again for the next one.
//
// The mic listens only while Atomic Live is on and waiting or working, never while
// it is paused or muted. Noise-only turns ("um") and an immediate repeat of the
// same words are dropped. Sessions are tagged with ATOMIC_LIVE_SPEECH_OWNER so a
// voice call or composer dictation never feeds Atomic Live.
// Privacy: what the person says is passed on once and never logged or stored.

import type { AtomicLiveHudState } from "./atomic-live";

/** Silence that ends a spoken command. Snappier than a call (1.5 s): Atomic Live
 * commands are short, and 800 ms still lets a natural pause through. */
export const ATOMIC_LIVE_ENDPOINT_MS = 800;
export const ATOMIC_LIVE_SPEECH_OWNER = "atomic-live";
/** The same words again this soon are the recognizer repeating itself. */
export const DUPLICATE_WINDOW_MS = 1_200;
/** A turn that ends this fast with no words is a failed start, not silence. */
export const QUICK_END_MS = 2_000;
export const MAX_QUICK_FAILURES = 3;
export const RELISTEN_MS = 120;
export const BACKOFF_MS = 1_000;
export const MAX_HEARD_CHARS = 200;
const MAX_SPOKEN_CHARS = 4_000;

export type AtomicLiveMicState = "off" | "listening" | "hearing" | "muted" | "paused" | "denied" | "unavailable";
export interface AtomicLiveMicView { mic: AtomicLiveMicState; heard: string }

export interface AtomicLiveSpeechLine { partial?: boolean; text?: string; error?: string; owner?: string }
export interface AtomicLiveSpeechEnd { code: number | null; reason?: string; owner?: string }

/** The slice of window.ogb Atomic Live's voice uses (electron/preload.cjs). */
export interface AtomicLiveSpeechBridge {
  speechStart(options: { endpointMs: number; owner: string }): Promise<void>;
  speechStop(): Promise<void>;
  onSpeechTranscript(cb: (line: AtomicLiveSpeechLine) => void): () => void;
  onSpeechEnd(cb: (info: AtomicLiveSpeechEnd) => void): () => void;
}

interface Timers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AtomicLiveVoiceDeps {
  speech: AtomicLiveSpeechBridge;
  /** One finished spoken turn, already trimmed. */
  submit(text: string): void;
  onChange(view: AtomicLiveMicView): void;
  now?: () => number;
  timers?: Timers;
}

export interface AtomicLiveVoice {
  start(): void;
  stop(): void;
  /** The Atomic Live session's state: the mic listens only while active or working. */
  setSession(state: AtomicLiveHudState): void;
  mute(): void;
  unmute(): void;
  /** Try the mic again after a permission or start failure. */
  retry(): void;
  view(): AtomicLiveMicView;
}

const PERMISSION_REASONS = new Set(["speech-not-authorized", "mic-not-authorized"]);
const BROKEN_REASONS = new Set(["helper-build-failed"]);
const FILLER_ONLY = /^(?:(?:u+m+|u+h+|uhm|erm?|h+m+|m+|a+h+|o+h+|eh|huh|ha+)\s*)+$/;

/** The words worth submitting, or null for silence, noise and fillers. */
export function meaningfulSpeech(text: string): string | null {
  const said = text.trim().replace(/\s+/g, " ");
  const bare = said.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
  if (!bare || !/[\p{L}\p{N}]/u.test(bare) || FILLER_ONLY.test(bare)) return null;
  return said.slice(0, MAX_SPOKEN_CHARS);
}

function sameWords(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function createAtomicLiveVoice(deps: AtomicLiveVoiceDeps): AtomicLiveVoice {
  const now = deps.now ?? Date.now;
  const timers: Timers = deps.timers ?? {
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let started = false;
  let muted = false;
  let session: AtomicLiveHudState = "active";
  let blocked: "denied" | "unavailable" | null = null;
  let running = false;
  let startedAt = 0;
  let heard = "";
  let quickFailures = 0;
  let last: { words: string; at: number } | null = null;
  let timer: unknown = null;
  let shown = "";
  let offTranscript: (() => void) | null = null;
  let offEnd: (() => void) | null = null;

  function view(): AtomicLiveMicView {
    if (!started) return { mic: "off", heard: "" };
    if (blocked) return { mic: blocked, heard: "" };
    if (muted) return { mic: "muted", heard: "" };
    if (session !== "active" && session !== "working") return { mic: "paused", heard: "" };
    return heard ? { mic: "hearing", heard } : { mic: "listening", heard: "" };
  }

  function notify() {
    const next = view();
    const key = next.mic + "\n" + next.heard;
    if (key === shown) return;
    shown = key;
    deps.onChange(next);
  }

  const wanted = () => started && !blocked && !muted && (session === "active" || session === "working");

  function clearTimer() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function later(ms: number) {
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = null;
      sync();
    }, ms);
  }

  function begin() {
    running = true;
    startedAt = now();
    heard = "";
    deps.speech.speechStart({ endpointMs: ATOMIC_LIVE_ENDPOINT_MS, owner: ATOMIC_LIVE_SPEECH_OWNER }).catch(() => {
      ended({ code: 1, reason: "helper-start-failed", owner: ATOMIC_LIVE_SPEECH_OWNER });
    });
  }

  function halt() {
    running = false;
    heard = "";
    void deps.speech.speechStop().catch(() => {});
  }

  function sync() {
    clearTimer();
    if (wanted() && !running) begin();
    else if (!wanted() && running) halt();
    notify();
  }

  function submitOnce(said: string) {
    const words = sameWords(said);
    const at = now();
    if (last && last.words === words && at - last.at < DUPLICATE_WINDOW_MS) return;
    last = { words, at };
    deps.submit(said);
  }

  function heardLine(line: AtomicLiveSpeechLine) {
    if (line.owner !== ATOMIC_LIVE_SPEECH_OWNER || !running || line.error) return;
    const text = typeof line.text === "string" ? line.text.trim() : "";
    if (!text) return;
    heard = text.slice(0, MAX_HEARD_CHARS);
    notify();
  }

  function ended(info: AtomicLiveSpeechEnd) {
    if (!running) return;
    if (info.owner !== ATOMIC_LIVE_SPEECH_OWNER) {
      // Another voice feature (a call, composer dictation) took the mic, which
      // silently ended this turn. Atomic Live yields: unmute takes the mic back.
      running = false;
      heard = "";
      muted = true;
      return sync();
    }
    running = false;
    const said = meaningfulSpeech(heard);
    heard = "";
    const quick = now() - startedAt < QUICK_END_MS;
    if (info.code === 2) {
      blocked = "unavailable";
      return sync();
    }
    if (info.code === 1 && info.reason && PERMISSION_REASONS.has(info.reason)) {
      blocked = "denied";
      return sync();
    }
    if (info.code === 1 && info.reason && BROKEN_REASONS.has(info.reason)) {
      blocked = "unavailable";
      return sync();
    }
    if (said) {
      quickFailures = 0;
      submitOnce(said);
      notify();
      return later(RELISTEN_MS);
    }
    if (info.code === 1 && quick) {
      quickFailures++;
      if (quickFailures >= MAX_QUICK_FAILURES) {
        blocked = "unavailable";
        return sync();
      }
      notify();
      return later(BACKOFF_MS);
    }
    quickFailures = 0;
    notify();
    later(RELISTEN_MS);
  }

  return {
    start() {
      if (started) return;
      started = true;
      offTranscript = deps.speech.onSpeechTranscript(heardLine);
      offEnd = deps.speech.onSpeechEnd(ended);
      sync();
    },
    stop() {
      if (!started) return;
      clearTimer();
      if (running) halt();
      started = false;
      offTranscript?.();
      offEnd?.();
      offTranscript = offEnd = null;
      notify();
    },
    setSession(state) {
      session = state;
      sync();
    },
    mute() {
      muted = true;
      sync();
    },
    unmute() {
      muted = false;
      sync();
    },
    retry() {
      blocked = null;
      quickFailures = 0;
      sync();
    },
    view,
  };
}
