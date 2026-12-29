// Show and tell's ear: while a trail is drawn, Atomic Speech.app hears what is said, on this Mac. The recognizer belongs
// to one feature at a time, so a microphone already in use is left alone.
export const POINT_SPEECH_OWNER = "show-and-tell";
/** How long the last words may take after the keys are let go. */
const LAST_WORDS_MS = 6_000;

/** `onWords(id, text)`: what was said, once, after the capture it belongs to was let go. `onListening(on)`: the microphone
 * is open, or no longer. `onRefused()`: macOS does not let Atomic use it. */
/** `speech`: { start, finish, stop, owner(), busy() }: `owner()` is who has the recognizer, `busy()` another feature that
 * has the microphone. */
export function createPointVoice({ speech, onWords, onListening = () => {}, onRefused = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let session = null;
  /** Only a session that is still this one's is stopped: the composer's mic may have replaced it. */
  const stop = () => { if (speech.owner() === POINT_SPEECH_OWNER) speech.stop(); };

  function settle(current, words) {
    if (session !== current) return;
    session = null;
    onListening(false);
    if (current.timer) clearTimer(current.timer);
    if (words.trim() && current.released) current.released(words.trim());
  }

  function drop() {
    const current = session;
    if (!current) return;
    session = null;
    onListening(false);
    if (current.timer) clearTimer(current.timer);
    stop();
  }

  return {
    /** A trail began. */
    start() {
      if (session || speech.owner() || speech.busy()) return false;
      const current = { heard: "", released: null, timer: null };
      session = current;
      // What startSpeech reports to is a window: this stands in for one, so the words come here first.
      speech.start({
        isDestroyed: () => session !== current,
        webContents: {
          send: (channel, value) => {
            if (session !== current || value?.owner !== POINT_SPEECH_OWNER) return;
            if (channel === "speech:transcript" && typeof value.text === "string") current.heard = value.text;
            else if (channel === "speech:transcript" && value.listening === true && !current.released) onListening(true);
            else if (channel === "speech:end") {
              if (value.reason === "mic-not-authorized") onRefused();
              if (current.released) settle(current, current.heard);
              else current.ended = true;
            }
          },
        },
      }, { owner: POINT_SPEECH_OWNER, announce: true });
      return true;
    },
    /** The keys were let go and a capture was made. */
    released(id) {
      const current = session;
      if (!current || current.released) return;
      current.released = words => onWords(id, words);
      onListening(false);
      if (current.ended) { settle(current, current.heard); return; }
      if (speech.owner() === POINT_SPEECH_OWNER) speech.finish();
      current.timer = setTimer(() => {
        const words = current.heard;
        stop();
        settle(current, words);
      }, LAST_WORDS_MS);
    },
    drop,
  };
}
