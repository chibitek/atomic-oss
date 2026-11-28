import { test } from "node:test";
import assert from "node:assert/strict";
import { SpeechTranscript } from "./speech-transcript.mjs";

// Mirrors Apple's recognizer: partials grow from empty after every pause and
// only the last result of each utterance carries utteranceEnd.
const partial = (t, text) => t.update({ text, partial: true, utteranceEnd: false });
const end = (t, text) => t.update({ text, partial: true, utteranceEnd: true });
const final = (t, text) => t.update({ text, partial: false, utteranceEnd: true });

test("a partial replaces the utterance in progress instead of appending", () => {
  const t = new SpeechTranscript();
  partial(t, "Either");
  partial(t, "Either either");
  partial(t, "Either either get");
  assert.equal(partial(t, "Either either get rid of it"), "Either either get rid of it");
});

test("an ended utterance is kept when the recognizer restarts after a pause", () => {
  const t = new SpeechTranscript();
  partial(t, "First line");
  end(t, "First line.");
  assert.equal(partial(t, "Second"), "First line. Second");
  assert.equal(partial(t, "Second line"), "First line. Second line");
  end(t, "Second line.");
  assert.equal(final(t, "Second line."), "First line. Second line.");
});

test("committed text is never rewritten by later or stale results", () => {
  const t = new SpeechTranscript();
  end(t, "I walked to the store.");
  partial(t, "Then");
  assert.equal(partial(t, "Then home"), "I walked to the store. Then home");
  assert.equal(partial(t, ""), "I walked to the store. Then home");
  assert.ok(t.value().startsWith("I walked to the store."));
});

test("deliberate repetition after a pause survives", () => {
  const t = new SpeechTranscript();
  end(t, "Go team");
  partial(t, "Go");
  assert.equal(end(t, "Go team"), "Go team Go team");
});

test("an empty final commits what was heard instead of losing it", () => {
  const t = new SpeechTranscript();
  end(t, "Keep this.");
  partial(t, "And this");
  assert.equal(final(t, ""), "Keep this. And this");
});
