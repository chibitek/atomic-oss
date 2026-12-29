// Swappable two-way full-duplex voice adapter interface for Atomic Live.
// Gemini Live Duplex 1 (src/lib/gemini-live-voice.ts) is the first wired
// provider; Fish Audio Live 3 or other realtime duplex engines can implement
// this interface later without refactoring the HUD, driver, or iOS bridge.
import type { AtomicLiveMicView, AtomicLiveVoice } from "./atomic-live-voice";

export type DuplexVoiceProviderId = "gemini-live-duplex-1" | "fish-audio-live-3" | (string & {});

export interface DuplexVoiceAdapter extends AtomicLiveVoice {
  readonly providerId: DuplexVoiceProviderId;
  /** Interrupt the assistant's current spoken output immediately (barge-in). */
  bargeIn(): void;
  /** True while the remote full-duplex model is actively speaking. */
  isSpeaking(): boolean;
}

export interface DuplexVoiceCallbacks {
  onChange(view: AtomicLiveMicView): void;
  onSpeakingChange?(speaking: boolean): void;
  onConnectionChange?(connected: boolean): void;
}
