import path from "node:path";

export const WINDOWS_HELPER_SCRIPT = "atomic-dictation.ps1";
export const WINDOWS_ENGINE_EXE = "atomic-dictation-win.exe";

/** English HUD lines, used until the renderer sends the active language's. */
export const HUD_FALLBACK = Object.freeze({
  listening: "Listening. Press the shortcut again to stop, Esc to cancel.",
  listeningHipaa: "Listening. HIPAA mode: nothing leaves this PC.",
  transcribing: "Finishing.",
  correcting: "Correcting.",
  cancelled: "Cancelled.",
  nothingHeard: "Nothing heard.",
  busy: "Still typing the last one.",
  micDenied: "Atomic can't use the microphone. Check Windows Settings > Privacy > Microphone.",
  secureField: "That is a password field. Nothing was typed.",
  appDisabled: "Dictation is off in this app.",
  engineUnsupported: "Windows speech recognition is not installed for any language on this PC.",
  engineFailed: "Windows speech recognition stopped. Try again.",
  pasteFailed: "Couldn't type here. The words are on the clipboard.",
  pausedOtherApp: "Paused while another app is in front. Switch back to keep typing.",
  pausedHeldText: "You switched apps, so the words are on the clipboard.",
});

/** The helper script: Resources in a packaged app, the source tree in development. */
export function windowsHelperPath({ isPackaged, resourcesPath, appPath }) {
  return isPackaged
    ? path.join(resourcesPath, "atomic-dictation", WINDOWS_HELPER_SCRIPT)
    : path.join(appPath, "electron", "resources", "windows", WINDOWS_HELPER_SCRIPT);
}

/** The Parakeet engine: Resources in a packaged app, the cargo build in development. */
export function windowsEnginePath({ isPackaged, resourcesPath, appPath }) {
  return isPackaged
    ? path.join(resourcesPath, "atomic-dictation", WINDOWS_ENGINE_EXE)
    : path.join(appPath, "native", "AtomicDictationWin", "target", "release", WINDOWS_ENGINE_EXE);
}

/** Which speech engine a take uses: Parakeet when its program and model are
 * both here, it has not failed this session and it is ready; otherwise
 * Windows' own. Pure, for tests. */
export function pickWindowsEngine({ enginePresent, modelReady, engineFailed, engineReady }) {
  if (!enginePresent || !modelReady || engineFailed) return "windows";
  return engineReady ? "parakeet" : "windows";
}

/** powershell.exe arguments for the helper. -STA: the clipboard needs a
 * single-threaded apartment. Bypass applies to this one process only. */
export function windowsHelperArgs(scriptPath, { check = false } = {}) {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", scriptPath, ...(check ? ["-Check"] : [])];
}

/** Joins one recognized phrase onto what this take already typed: System.Speech
 * returns phrases without a leading space, so every phrase after the first
 * gets one. Nothing typed is ever rewritten. */
export function joinChunk(text, { first }) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return first ? clean : ` ${clean}`;
}

/** Whether the shortcut should be let go while `app` is in front: the person
 * switched dictation off there (Settings > Dictation, per-app switches). */
export function passThroughFor(settings, app) {
  const id = app?.bundleId;
  return typeof id === "string" && settings.disabledApps.includes(id);
}


export function windowsDictationPaths(app, resourcesPath) {
  const location = { isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath };
  return { scriptPath: windowsHelperPath(location), enginePath: windowsEnginePath(location) };
}
