// Runs one dictation session with Atomic's speech helper, the way the desktop
// app does (electron/speech.mjs): LaunchServices starts the helper bundle so
// macOS attributes the microphone and speech prompts to it, its stdout goes to
// a file we tail, and marker files ask it to finish or stop.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { SpeechLines, speechHelperCandidates, type Transcript } from "./speech-model";

export interface DictationHandlers {
  onTranscript(transcript: Transcript): void;
  /** `reason` is set when it ended on an error rather than by the person. */
  onEnd(reason?: string): void;
}

const FINISH_GRACE_MS = 4_000;

export function findSpeechHelper(entryPaths: readonly string[]): string | undefined {
  if (process.platform !== "darwin") return undefined;
  return speechHelperCandidates(entryPaths, homedir()).find((bundle) => existsSync(join(bundle, "Contents", "MacOS", "speech-helper")));
}

export class Dictation {
  private dir?: string;
  private ended = false;
  private requested = false;
  private graceTimer?: ReturnType<typeof setTimeout>;

  private constructor(private readonly handlers: DictationHandlers) {}

  static start(bundle: string, handlers: DictationHandlers): Dictation {
    const session = new Dictation(handlers);
    session.launch(bundle);
    return session;
  }

  private launch(bundle: string): void {
    const dir = mkdtempSync(join(tmpdir(), "atomic-vscode-speech-"));
    this.dir = dir;
    const output = join(dir, "stdout.ndjson");
    writeFileSync(output, "");
    const lines = new SpeechLines();
    let offset = 0;
    let error: string | undefined;
    let heard = false;
    const drain = () => {
      let content: string;
      try {
        content = readFileSync(output, "utf8");
      } catch {
        return;
      }
      if (content.length <= offset) return;
      const chunk = content.slice(offset);
      offset = content.length;
      for (const event of lines.push(chunk)) {
        if (event.kind === "error") error = event.reason;
        else if (!this.ended) {
          heard = true;
          this.handlers.onTranscript(event.transcript);
        }
      }
    };
    watchFile(output, { interval: 50, persistent: false }, drain);
    const args = ["-n", "-g", "-W", "-o", output, "--stderr", join(dir, "stderr.log"), bundle, "--args", "--stop-file", join(dir, "stop"), "--finish-file", join(dir, "finish")];
    const child = spawn("/usr/bin/open", args, { stdio: "ignore" });
    child.on("close", () => {
      drain();
      unwatchFile(output, drain);
      // macOS kills the helper outright when microphone access is denied, so
      // silence before anyone asked it to stop is reported, not ignored.
      this.end(error ?? (heard || this.requested ? undefined : "helper-exited"));
    });
    child.on("error", () => {
      unwatchFile(output, drain);
      this.end("helper-start-failed");
    });
  }

  /** Stops listening and keeps the final transcript. */
  finish(): void {
    if (this.ended || !this.dir) return;
    this.requested = true;
    this.mark("finish");
    this.graceTimer ??= setTimeout(() => this.stop(), FINISH_GRACE_MS);
  }

  /** Stops at once. */
  stop(): void {
    if (this.ended || !this.dir) return;
    this.requested = true;
    this.mark("stop");
    this.end();
  }

  private mark(name: string): void {
    try {
      writeFileSync(join(this.dir!, name), name);
    } catch {
      // the session directory is already gone: the helper has exited
    }
  }

  private end(reason?: string): void {
    if (this.ended) return;
    this.ended = true;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.handlers.onEnd(reason);
    const dir = this.dir;
    // The helper polls the stop marker every 100 ms; give it time to see it.
    if (dir) setTimeout(() => rmSync(dir, { recursive: true, force: true }), 1_000);
  }
}
