// Dictation through Atomic's on-device speech helper (electron/resources/
// speech-helper.swift, shipped as "Atomic Speech.app"). Pure parts: finding
// the helper and reading its NDJSON output.

import { join } from "node:path";

export interface Transcript {
  text: string;
  final: boolean;
}

export type SpeechEvent = { kind: "transcript"; transcript: Transcript } | { kind: "error"; reason: string };

export const SPEECH_BUNDLE = "Atomic Speech.app";

/** The outermost .app in the editor's MCP entry (command, then args): the installed Atomic.app. */
export function atomicAppFrom(paths: readonly string[]): string | undefined {
  for (const path of paths) {
    const match = /^(.*?\.app)(?=\/Contents\/)/.exec(path);
    if (match) return match[1];
  }
  return undefined;
}

/** Where to look for the helper, best first. */
export function speechHelperCandidates(entryPaths: readonly string[], home: string): string[] {
  const apps = [atomicAppFrom(entryPaths), "/Applications/Atomic.app", join(home, "Applications", "Atomic.app")].filter((app): app is string => Boolean(app));
  return [...new Set(apps)].map((app) => join(app, "Contents", "Resources", SPEECH_BUNDLE));
}

/** Splits the helper's stdout (read from a growing file) into events. */
export class SpeechLines {
  private buffer = "";

  push(chunk: string): SpeechEvent[] {
    this.buffer += chunk;
    const events: SpeechEvent[] = [];
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      const record = parsed as { error?: unknown; text?: unknown; partial?: unknown };
      if (typeof record.error === "string") events.push({ kind: "error", reason: record.error });
      else if (typeof record.text === "string") events.push({ kind: "transcript", transcript: { text: record.text, final: record.partial === false } });
    }
    return events;
  }
}

export function speechErrorText(reason: string): string {
  switch (reason) {
    case "speech-not-authorized":
      return "Speech recognition is off for Atomic. Turn it on in System Settings > Privacy & Security > Speech Recognition, then try again.";
    case "mic-failed":
      return "Atomic can't use the microphone. Allow it in System Settings > Privacy & Security > Microphone, then try again.";
    case "mic-not-authorized":
      return "Atomic can't use the microphone. Allow Atomic Speech in System Settings > Privacy & Security > Microphone, then try again.";
    case "no-speech":
      return "Atomic didn't hear anything. Try again and speak after the mic turns on.";
    case "recognizer-unavailable":
      return "On-device speech recognition isn't available for your language right now.";
    case "recognition-error":
      return "Dictation stopped: the recognizer couldn't make out any speech.";
    case "no-helper":
      return "Dictation uses Atomic's speech helper. Install or update the Atomic app, then try again.";
    case "unsupported-platform":
      return "Dictation works on macOS, using Atomic's on-device speech recognition.";
    case "helper-exited":
      return "Dictation stopped before any speech was recognized. If macOS asked for microphone access, allow it and try again.";
    default:
      return `Dictation failed (${reason}).`;
  }
}
