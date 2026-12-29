// Desktop setup: browser choice and macOS permission requests, with the caller's IPC boundary.
import { execFile } from "node:child_process";
import path from "node:path";
import { chooserProfiles, createBrowserOpener, detectBrowsers, normalizeChoice, profileLabel, readChoiceFile, writeChoiceFile } from "./browser-choice.mjs";
const choiceFile = app => path.join(app.getPath("userData"), "browser-choice.json");
export function setupBrowserOpener({ app, dialog, shell, getWindow }) {
return createBrowserOpener({
  readChoice: () => readChoiceFile(choiceFile(app)),
  writeChoice: (choice) => writeChoiceFile(choiceFile(app), choice),
  systemDefaultName: () => {
    try {
      return app.getApplicationNameForProtocol("https://example.com");
    } catch {
      return "";
    }
  },
  ask: async (browser) => {
    const offered = chooserProfiles(browser.profiles);
    const buttons = [...offered.map(profileLabel), "My default browser"];
    const options = {
      type: "question",
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      message: `Which ${browser.name} profile should Atomic open sign-in pages and links in?`,
      detail: "Pick the profile you use for work, so you sign in with the right account. You can change this any time in Settings > General.",
      checkboxLabel: "Remember my choice",
      checkboxChecked: true,
    };
    const window = getWindow();
    const owner = window && !window.isDestroyed() ? window : undefined;
    const { response, checkboxChecked } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    const profile = offered[response];
    const choice = profile
      ? { browser: browser.id, profileDirectory: profile.directory, profileName: profileLabel(profile) }
      : { browser: "default" };
    return { choice, remember: checkboxChecked };
  },
  openDefault: (url) => shell.openExternal(url),
  launch: (command, args) => new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15_000 }, (error) => (error ? reject(error) : resolve()));
  }),
});
}

export function registerBrowserChoices({ ipcMain, localOnly, app }) {
// Settings > General > "Open links in": the browsers and profiles on this
// computer, and the saved choice.
ipcMain.handle("browser:choices", localOnly("browser:choices", () => ({
  choice: readChoiceFile(choiceFile(app)),
  browsers: detectBrowsers().map(({ id, name, profiles }) => ({ id, name, profiles: profiles.map(({ directory, name: profileName, email }) => ({ directory, name: profileName, ...(email ? { email } : {}) })) })),
})));
ipcMain.handle("browser:set-choice", localOnly("browser:set-choice", (_event, raw) => {
  const choice = normalizeChoice(raw);
  writeChoiceFile(choiceFile(app), choice);
  return choice;
}));

}

export function registerSetupPermissions({ ipcMain, localOnly, nativeActions, systemPreferences, desktopCapturer }) {
// Status for the setup wizard. Microphone and Accessibility are live reads.
// Screen Recording is read through CGPreflightScreenCaptureAccess, which macOS
// caches per process: "granted" is true, but a switch turned on in System
// Settings reads as not granted until Atomic restarts (macOS itself offers
// "Quit & Reopen" then). The wizard says so instead of claiming it is off.
ipcMain.handle("perm:status", () => {
  if (!nativeActions.appleMediaPermissions) return { mic: "unsupported", screen: "unsupported", accessibility: "unsupported" };
  let accessibility = "unknown";
  try {
    accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not-granted";
  } catch {}
  return {
    mic: systemPreferences.getMediaAccessStatus?.("microphone") ?? "unknown",
    screen: systemPreferences.getMediaAccessStatus?.("screen") ?? "unknown",
    accessibility,
  };
});

// Screen Recording: a real capture from this process is the only request
// macOS honours, and it is what puts Atomic in System Settings > Privacy &
// Security > Screen Recording at all. Opening that page before anything had
// asked showed a list without Atomic in it (Kevin's setup, 0.1.123). A 1x1
// thumbnail is enough: macOS prompts on the first call and lists the app.
ipcMain.handle("perm:request-screen", localOnly("perm:request-screen", async () => {
  if (!nativeActions.appleMediaPermissions) return "unsupported";
  try {
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } });
  } catch {
    // denied or dismissed: the status below says which
  }
  return systemPreferences.getMediaAccessStatus?.("screen") ?? "unknown";
}));

// Accessibility (letting a bot click and type on this Mac): asking with the
// prompt flag shows macOS's own "Atomic would like to control this computer"
// dialog and adds Atomic to the Accessibility list, switched off.
ipcMain.handle("perm:request-accessibility", localOnly("perm:request-accessibility", () => {
  if (!nativeActions.appleMediaPermissions) return false;
  try {
    return systemPreferences.isTrustedAccessibilityClient(true);
  } catch {
    return false;
  }
}));
ipcMain.handle("perm:request-mic", localOnly("perm:request-mic", async () => {
  if (!nativeActions.appleMediaPermissions) return false;
  try {
    return await systemPreferences.askForMediaAccess("microphone");
  } catch {
    return false;
  }
}));

}
