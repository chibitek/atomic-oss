/**
 * What a voice call does when the Mac dictation helper ends a turn.
 *
 * Only a real permission failure is reported as one. Anything else (a
 * recognizer hiccup, a silent turn, an early exit) is transient: the words
 * heard so far are the turn, and with none the call quietly listens again.
 */

/** Silence that ends a spoken turn. 850 ms cut people off mid-thought. */
export const CALL_ENDPOINT_MS = 1500;
export const MAX_SILENT_RETRIES = 3;

const PERMISSION_REASONS = new Set(["speech-not-authorized", "mic-not-authorized"]);

export type CallSpeechEnd =
  | { kind: "note"; note: string }
  | { kind: "send"; text: string }
  | { kind: "listen"; failed: boolean }
  | { kind: "ignore" };

export function callSpeechEnd(input: {
  code: number | null;
  reason?: string;
  listening: boolean;
  heard: string;
  failures: number;
}): CallSpeechEnd {
  const { code, reason, listening } = input;
  if (code === 2) return { kind: "note", note: "Calls need macOS dictation, which isn't available here yet." };
  if (code === 1 && reason === "helper-build-failed") {
    return { kind: "note", note: "The dictation helper couldn't be built. Install Apple's Command Line Tools and try again." };
  }
  if (code === 1 && reason && PERMISSION_REASONS.has(reason)) {
    return { kind: "note", note: "Dictation needs Microphone + Speech Recognition access in System Settings." };
  }
  if (code === 1 && reason === "dictation-disabled") {
    return { kind: "note", note: "Turn on Dictation in System Settings → Keyboard → Dictation, then tap Try microphone again." };
  }
  // the helper exits after every final result; if we are still meant to be
  // listening, the turn ended and the next one starts
  if (!listening) return { kind: "ignore" };
  if (code !== 1) return { kind: "listen", failed: false };
  const heard = input.heard.trim();
  if (heard) return { kind: "send", text: heard };
  if (input.failures + 1 > MAX_SILENT_RETRIES) {
    return {
      kind: "note",
      note:
        reason === "recognizer-unavailable"
          ? "Speech recognition isn't available right now. Try again in a moment."
          : "The microphone stopped picking anything up. Tap Try microphone again.",
    };
  }
  return { kind: "listen", failed: true };
}
