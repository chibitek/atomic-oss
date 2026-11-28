// Apple's recognizer restarts its transcript after every pause in speech. It
// marks the last result of each utterance (the helper's `utteranceEnd`): that
// utterance is committed once and never rewritten, and every later result
// replaces only the utterance in progress. Audio timestamps cannot tell this
// apart: partial results carry none. Each helper owns one instance.
export class SpeechTranscript {
  committed = "";
  current = "";
  // the utterance just committed, until the next one starts
  closed = "";

  update({ text, partial, utteranceEnd }) {
    const words = text.trim();
    // a repeat of the closing result must not commit that utterance twice
    if (words && !(!this.current && words === this.closed)) {
      this.current = words;
      this.closed = "";
    }
    if ((utteranceEnd === true || partial === false) && this.current) {
      this.committed = this.value();
      this.closed = this.current;
      this.current = "";
    }
    return this.value();
  }

  value() { return [this.committed, this.current].filter(Boolean).join(" "); }
}
