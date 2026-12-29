// Speech helper lifecycle, main-process side. The Swift recognizer is a tiny
// background app because current macOS privacy enforcement requires the code
// calling Speech/AVFoundation to be launched with its own Info.plist identity.
// Compiled lazily in development; each recording session is one helper app.
import { execFile, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "electron";
import { SpeechTranscript } from "./speech-transcript.mjs";

import {
  buildSpeechHelper,
  speechHelperBinary,
  speechHelperBundle,
} from "./build-speech-helper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "resources", "speech-helper.swift");
const INFO = path.join(__dirname, "resources", "speech-helper-Info.plist");
const ANALYSIS = path.join(__dirname, "../native/DictationCore/Sources/DictationCore/TextAnalysis.swift");
// Packaged: the helper bundle ships pre-built + signed in Resources. A signed
// app bundle must never be rewritten — lazy compilation would break its seal.
const BUNDLE = app.isPackaged
  ? path.join(process.resourcesPath, "Atomic Speech.app")
  : speechHelperBundle;
const BIN = app.isPackaged
  ? path.join(BUNDLE, "Contents", "MacOS", "speech-helper")
  : speechHelperBinary;

let child = null;

function ensureBuilt() {
  if (app.isPackaged) return;
  const binaryMtime = existsSync(BIN) ? statSync(BIN).mtimeMs : 0;
  const stale = binaryMtime < Math.max(statSync(SRC).mtimeMs, statSync(INFO).mtimeMs, statSync(ANALYSIS).mtimeMs);
  if (!stale) return;
  buildSpeechHelper();
}

function sendEnd(win, info) {
  if (!win.isDestroyed()) win.webContents.send("speech:end", info);
}

/** A caller's tag for one session (Atomic Live passes "atomic-live"), echoed on that
 * session's transcript and end events so other listeners can tell it apart. */
export function speechOwner(options) {
  const owner = options?.owner;
  return typeof owner === "string" && /^[a-zA-Z][a-zA-Z-]{0,23}$/.test(owner) ? { owner } : {};
}

/** macOS's microphone question for the speech helper, asked without a recording: true, false, or null when it cannot say. */
export function askMicrophone() {
  if (process.platform !== "darwin") return Promise.resolve(null);
  let dir;
  try {
    ensureBuilt();
    dir = mkdtempSync(path.join(app.getPath("temp"), "openmausbot-speech-"));
  } catch {
    return Promise.resolve(null);
  }
  const output = path.join(dir, "stdout.ndjson");
  writeFileSync(output, "");
  return new Promise(resolve => {
    execFile("/usr/bin/open", ["-n", "-g", "-W", "-o", output, BUNDLE, "--args", "--ask-mic"], () => {
      let granted = null;
      try {
        const answer = JSON.parse(readFileSync(output, "utf8").trim()).microphone;
        if (typeof answer === "boolean") granted = answer;
      } catch { /* closed before it was answered */ }
      rmSync(dir, { recursive: true, force: true });
      resolve(granted);
    });
  });
}

/**
 * Start one recognition session. `endpointMs` is call-mode-only: composer
 * dictation deliberately keeps listening until its mic button is pressed.
 */
export function startSpeech(win, options = {}) {
  stopSpeech();
  const tag = speechOwner(options);
  if (process.platform !== "darwin") {
    sendEnd(win, { code: 2, reason: "unsupported-platform", ...tag });
    return;
  }
  const requested = Number(options?.endpointMs);
  const endpointMs = Number.isFinite(requested) && requested > 0
    ? Math.min(5_000, Math.max(250, Math.round(requested)))
    : 0;
  const args = endpointMs ? ["--endpoint-ms", String(endpointMs)] : [];
  if (options?.announce === true) args.push("--announce");

  try {
    ensureBuilt();
  } catch {
    sendEnd(win, { code: 1, reason: "helper-build-failed", ...tag });
    return;
  }

  // A direct spawn of Contents/MacOS/speech-helper loses the app-bundle
  // identity and TCC kills it for lacking a usage description. LaunchServices
  // preserves that identity. `open` redirects its stdout/stderr to files,
  // which we tail to retain the helper's NDJSON streaming contract.
  const sessionDir = mkdtempSync(path.join(app.getPath("temp"), "openmausbot-speech-"));
  const outputPath = path.join(sessionDir, "stdout.ndjson");
  const errorPath = path.join(sessionDir, "stderr.log");
  const stopPath = path.join(sessionDir, "stop");
  const finishPath = path.join(sessionDir, "finish");
  writeFileSync(outputPath, "");
  writeFileSync(errorPath, "");

  let proc;
  try {
    proc = spawn(
      "/usr/bin/open",
      [
        "-n",
        "-g",
        "-W",
        "-o",
        outputPath,
        "--stderr",
        errorPath,
        BUNDLE,
        "--args",
        ...args,
        "--stop-file",
        stopPath,
        "--finish-file",
        finishPath,
      ],
      { stdio: "ignore" },
    );
  } catch {
    rmSync(sessionDir, { recursive: true, force: true });
    sendEnd(win, { code: 1, reason: "helper-start-failed", ...tag });
    return;
  }

  const speechSession = { owner: tag.owner ?? "other", proc, outputPath, errorPath, stopPath, finishPath, sessionDir };
  child = speechSession;
  let buf = "";
  let offset = 0;
  let reportedError = null;
  let completed = false;
  const transcript = new SpeechTranscript();

  const drain = () => {
    let content;
    try {
      content = readFileSync(outputPath, "utf8");
    } catch {
      return;
    }
    if (content.length <= offset) return;
    buf += content.slice(offset);
    offset = content.length;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed.text === "string") parsed.text = transcript.update(parsed);
        if (typeof parsed.error === "string") reportedError = parsed.error;
        if (parsed.partial === false && typeof parsed.text === "string") completed = true;
        // A stopped/replaced helper can flush one last chunk. Never leak it
        // into the session that replaced it.
        if (child === speechSession && !win.isDestroyed()) {
          win.webContents.send("speech:transcript", { ...parsed, ...tag });
        }
      } catch {
        /* non-JSON noise on stdout — ignore */
      }
    }
  };
  watchFile(outputPath, { interval: 50, persistent: false }, drain);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    unwatchFile(outputPath, drain);
    rmSync(sessionDir, { recursive: true, force: true });
  };
  proc.on("close", (code) => {
    drain();
    cleanup();
    // stopSpeech() clears child before creating the stop marker. Suppressing
    // that close event is essential in call mode: intentional TTS muting must
    // not look like the natural end of a spoken turn.
    if (child !== speechSession) return;
    child = null;
    if (reportedError) {
      sendEnd(win, { code: 1, reason: reportedError, ...tag });
    } else if (completed && code === 0) {
      sendEnd(win, { code: 0, reason: "completed", ...tag });
    } else {
      sendEnd(win, { code: 1, reason: "helper-exited", ...tag });
    }
  });
  proc.on("error", () => {
    cleanup();
    if (child !== speechSession) return;
    child = null;
    sendEnd(win, { code: 1, reason: "helper-start-failed", ...tag });
  });
}

/** Who has the microphone through this helper, or null. */
export const speechInUse = () => child?.owner ?? null;

export function stopSpeech() {
  if (!child) return;
  const speechSession = child;
  child = null;
  try {
    writeFileSync(speechSession.stopPath, "stop");
  } catch {}
}

/** Finalize the active request and keep it owned until the recognizer emits
 * its final transcript. Used by push-to-talk key release. */
export function finishSpeech() {
  if (!child) return;
  try {
    writeFileSync(child.finishPath, "finish");
  } catch {}
}
