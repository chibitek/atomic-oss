// Wires the Atomic Live controller (electron/atomic-live-controller.mjs) to Electron.
// Called once from registerCuaIpc() in electron/cua.mjs.
import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, powerMonitor, screen } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import localOriginModule from "./local-origin.cjs";
import { createAtomicLiveController } from "./atomic-live-controller.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let controller = null;

export function registerAtomicLiveIpc() {
  if (controller) return controller;
  controller = createAtomicLiveController({
    BrowserWindow,
    globalShortcut,
    screen,
    powerMonitor,
    desktopCapturer,
    ipcMain,
    localOnly: localOriginModule.localOnly,
    preloadPath: path.join(here, "atomic-live-preload.cjs"),
    hudPath: path.join(here, "atomic-live-hud.html"),
    overlayPath: path.join(here, "atomic-live-overlay.html"),
  });
  controller.register();
  return controller;
}

/** Quitting or a crash of the main window turns Atomic Live off. */
export function stopAtomicLive() {
  controller?.hide();
}
