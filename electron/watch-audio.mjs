// Watch-Along on-device speech, main-process side (spec, "Transcript
// sources" item 3). Starts Atomic Dictation in its --watch-audio mode, which
// hears only the sound Atomic's own processes play (never the microphone) and
// turns it into timestamped text on this Mac. Like speech.mjs it launches the
// helper through LaunchServices so macOS asks for the system audio
// permission in the helper's own name.
//
// Nothing the helper hears is written to disk: its stdout is a named pipe in
// a private temporary folder, read as it arrives and forwarded to the page
// that asked. Transcript text is never logged.
//
// main.mjs registers watch:audioStart and watch:audioStop behind localOnly,
// and this module answers only the top-level frame of Atomic's own page, so
// the YouTube child frame cannot start or hear anything (acceptance A16).
import { execFile, spawn } from "node:child_process";
import { constants, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import path from "node:path";
import { promisify } from "node:util";

import { isMainFrameSender } from "./watch-capture.mjs";

/** Process taps arrived in macOS 14.2 (Darwin 23.2). */
const MIN_DARWIN = [23, 2];
const MAX_LINE = 64 * 1024;
const MAX_TEXT = 2_000;
const FAILURES = new Set(["unsupported", "model-missing", "no-audio", "engine-failed"]);

/** "ok", or why this computer cannot hear the player: "platform" (Windows,
 * Linux), "os-too-old", "intel" (Atomic Dictation ships in the Apple silicon
 * app only), "not-built". */
export function watchAudioSupport({ platform, darwinRelease, arch, helperPresent }) {
  if (platform !== "darwin") return "platform";
  const [major = 0, minor = 0] = String(darwinRelease).split(".").map((part) => Number.parseInt(part, 10) || 0);
  if (major < MIN_DARWIN[0] || (major === MIN_DARWIN[0] && minor < MIN_DARWIN[1])) return "os-too-old";
  if (arch !== "arm64") return "intel";
  if (!helperPresent) return "not-built";
  return "ok";
}

/** One line from the helper as an event for the page, or null. */
export function parseHelperLine(line) {
  if (!line || line.length > MAX_LINE) return null;
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  switch (value.event) {
    case "started":
      return { type: "started", engine: value.engine === "apple" || value.engine === "parakeet" ? value.engine : "unknown" };
    case "heard":
      return { type: "heard" };
    case "final": {
      const { text, startWallMs, endWallMs } = value;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return null;
      if (!Number.isFinite(startWallMs) || !Number.isFinite(endWallMs) || endWallMs < startWallMs) return null;
      return { type: "segment", text: text.trim(), startWallMs: Math.round(startWallMs), endWallMs: Math.round(endWallMs) };
    }
    case "error":
      return { type: "end", reason: FAILURES.has(value.reason) ? value.reason : "engine-failed" };
    default:
      return null;
  }
}

/**
 * @param {{
 *   bundlePath: string, tempDir: () => string, parentPid: number,
 *   support: () => string,
 *   launch?: (bundle: string, args: string[], stdoutPath: string) => { on(event: string, cb: (...args: any[]) => void): void },
 *   makeFifo?: (file: string) => Promise<unknown>,
 *   openPipe?: (file: string) => import("node:stream").Readable,
 * }} deps
 */
export function createWatchAudio(deps) {
  const makeFifo = deps.makeFifo ?? ((file) => promisify(execFile)("/usr/bin/mkfifo", ["-m", "600", file]));
  // Read and write so opening never waits for the helper, and non-blocking
  // so no thread sits on the pipe.
  const openPipe = deps.openPipe ?? ((file) => new Socket({ fd: openSync(file, constants.O_RDWR | constants.O_NONBLOCK), readable: true, writable: false }));
  const launch = deps.launch ?? ((bundle, args, stdoutPath) =>
    spawn("/usr/bin/open", ["-n", "-g", "-W", "-o", stdoutPath, "--stderr", "/dev/null", bundle, "--args", ...args], { stdio: "ignore" }));
  let current = null;

  function finish(session, info) {
    if (session.done) return;
    session.done = true;
    if (current === session) current = null;
    try { writeFileSync(session.stopPath, "stop"); } catch {}
    session.pipe?.destroy();
    // The helper sees the stop file within a quarter second; give it time
    // before the folder (and the file) go away.
    setTimeout(() => rmSync(session.dir, { recursive: true, force: true }), 2_000).unref?.();
    if (info) session.send({ type: "end", ...info });
  }

  return {
    /** Start hearing the player for the page that sent `event`; `send`
     * delivers events to that page. Resolves "ok" or why it cannot. */
    async start(event, send, options = {}) {
      if (!isMainFrameSender(event)) throw new Error("watch:audioStart answers only Atomic's own page");
      const support = deps.support();
      if (support !== "ok") return support;
      if (current) finish(current, { reason: "replaced" });
      const dir = mkdtempSync(path.join(deps.tempDir(), "atomic-watch-audio-"));
      const session = { dir, stopPath: path.join(dir, "stop"), send, done: false, pipe: null };
      current = session;
      try {
        const stdoutPath = path.join(dir, "out");
        await makeFifo(stdoutPath);
        if (session.done) return "replaced";
        session.pipe = openPipe(stdoutPath);
        let buffer = "";
        session.pipe.setEncoding?.("utf8");
        session.pipe.on("data", (chunk) => {
          if (session.done) return;
          buffer += chunk;
          if (buffer.length > MAX_LINE * 4) buffer = buffer.slice(-MAX_LINE);
          let newline;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            const parsed = parseHelperLine(buffer.slice(0, newline).trim());
            buffer = buffer.slice(newline + 1);
            if (!parsed) continue;
            if (parsed.type === "end") finish(session, { reason: parsed.reason });
            else send(parsed);
          }
        });
        session.pipe.on("error", () => finish(session, { reason: "helper-exited" }));
        const engine = options.engine === "apple" || options.engine === "parakeet" ? ["--engine", options.engine] : [];
        const child = launch(deps.bundlePath, ["--watch-audio", "--parent-pid", String(deps.parentPid), "--stop-file", session.stopPath, ...engine], stdoutPath);
        child.on("close", () => setTimeout(() => finish(session, { reason: "helper-exited" }), 250));
        child.on("error", () => finish(session, { reason: "helper-exited" }));
      } catch {
        finish(session, null);
        return "helper-failed";
      }
      return "ok";
    },
    stop() {
      if (current) finish(current, null);
    },
  };
}
