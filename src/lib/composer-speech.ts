type SpeechBridge = Pick<NonNullable<Window["ogb"]>, "speechStart" | "speechStop" | "onSpeechTranscript" | "onSpeechEnd">;

/** One composer capture. Closing synchronously rejects even already queued
 * callbacks before Send clears the draft or navigation mounts a new one. */
export function startComposerSpeechSession(
  bridge: SpeechBridge, base: string, onText: (text: string) => void,
  onEnd: (info: { code: number | null; reason?: string }) => void,
): () => void {
  let active = true;
  const offTranscript = bridge.onSpeechTranscript(line => {
    if (active && typeof line.text === "string") onText(base ? `${base} ${line.text}` : line.text);
  });
  const offEnd = bridge.onSpeechEnd(info => {
    if (!active) return;
    active = false;
    offTranscript();
    offEnd();
    onEnd(info);
  });
  void bridge.speechStart().catch(() => {
    if (!active) return;
    active = false;
    offTranscript();
    offEnd();
    onEnd({ code: 1, reason: "helper-start-failed" });
  });
  return () => {
    if (!active) return;
    active = false;
    offTranscript();
    offEnd();
    void bridge.speechStop().catch(() => {});
  };
}

/** What to tell the person when dictation ends with an error: the message
 * key, and which privacy pane the "Open System Settings" button opens. */
export function dictationEndNotice(code: number | null, reason?: string) {
  if (code === 2) return { key: "composer.dictation.macOnly", pane: null } as const;
  if (reason === "no-speech") return { key: "composer.dictation.noSpeech", pane: null } as const;
  if (code !== 1) return null;
  // The helper names which grant is missing; anything else it reports
  // (a TCC kill, a failed start) is still most often the microphone.
  return { key: "composer.dictation.permission", pane: reason === "speech-not-authorized" ? "speech" : "mic" } as const;
}
