// Wires Show and tell (electron/point-main.mjs) to Electron. Called once from main.mjs; its IPC answers only Atomic's own
// page on this computer (localOnly).
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, desktopCapturer, ipcMain, screen, shell, systemPreferences } from "electron";
import localOriginModule from "./local-origin.cjs";
import { createShowAndTell, pointerHelperBinary, pointerSupported } from "./point-main.mjs";
import { askMicrophone, finishSpeech, speechInUse, startSpeech, stopSpeech } from "./speech.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { isLocalSender, localOnly } = localOriginModule;
const pane = name => shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${name}`);

/** `available()`: this computer's own server is home. `request(route, init)`: a fetch of it as its owner.
 * `mainWindow()` and `showMainWindow()`: Atomic's window. `dictating()`: system-wide dictation has the microphone. */
export function registerShowAndTell({ available, request, mainWindow, showMainWindow, dictating, log }) {
  let pendingOpen = null;
  const local = win => win && !win.isDestroyed() && isLocalSender({ sender: win.webContents });
  const send = value => {
    const win = mainWindow();
    if (local(win)) win.webContents.send("point:event", value);
  };
  const feature = createShowAndTell({
    BrowserWindow, screen, spawn, available, request, log,
    userData: app.getPath("userData"),
    cardFile: path.join(here, "point-card.html"),
    supported: pointerSupported(process.platform, process.getSystemVersion()),
    helperBinary: () => pointerHelperBinary({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    frontWindow: () => {
      const win = mainWindow();
      return local(win) && win.isFocused() ? win : null;
    },
    windowTitles: async () => (await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } })).map(source => source.name),
    speech: { start: startSpeech, finish: finishSpeech, stop: stopSpeech, owner: speechInUse, busy: dictating, askMicrophone },
    isTrusted: () => process.platform === "darwin" && systemPreferences.isTrustedAccessibilityClient(false),
    openAccessibility: () => void pane("Privacy_Accessibility"),
    openScreenRecording: () => void pane("Privacy_ScreenCapture"),
    openMicrophone: () => void pane("Privacy_Microphone"),
    openThread: target => {
      pendingOpen = target;
      showMainWindow();
      send({ kind: "open", ...target });
    },
    onState: state => send({ kind: "state", state }),
  });

  const handle = (channel, handler) => ipcMain.handle(channel, localOnly(channel, handler));
  handle("point:state", () => feature.state());
  handle("point:set", (_event, patch) => feature.set(patch));
  handle("point:permission", (_event, kind) => feature.requestPermission(String(kind)));
  handle("point:context", (_event, value) => feature.setContext(value));
  handle("point:refresh", () => feature.refresh());
  handle("point:taken", (event, id, taken) => feature.taken(BrowserWindow.fromWebContents(event.sender), id, taken));
  /** A page that has just loaded asks whether it was opened for a conversation. */
  handle("point:opened", () => {
    const target = pendingOpen;
    pendingOpen = null;
    return target;
  });
  return feature;
}
