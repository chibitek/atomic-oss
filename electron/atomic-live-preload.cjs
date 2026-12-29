// Preload for Atomic Live's HUD pill and pointing overlay only
// (electron/atomic-live-controller.mjs). Exposes nothing that reaches the system.
const { contextBridge, ipcRenderer } = require("electron");

function listen(channel, cb) {
  const handler = (_event, value) => cb(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("atomicLive", {
  act: (type, text) => ipcRenderer.invoke("atomic-live-hud:action", { type, text }),
  resize: (size) => ipcRenderer.invoke("atomic-live-hud:resize", size),
  onStatus: (cb) => listen("atomic-live-hud:status", cb),
  onMic: (cb) => listen("atomic-live-hud:mic", cb),
  onPoint: (cb) => listen("atomic-live-overlay:point", cb),
});
