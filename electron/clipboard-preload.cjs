// Bridge for the clipboard palette only (electron/clipboard-palette.html).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atomicClipboard", {
  analyze: (id, action) => ipcRenderer.invoke("clipboard:analyze", id, action),
  copyAnalysis: (text) => ipcRenderer.invoke("clipboard:copy-analysis", text),
  list: (query) => ipcRenderer.invoke("clipboard:list", query),
  paste: (id) => ipcRenderer.invoke("clipboard:paste", id),
  pin: (id, pinned) => ipcRenderer.invoke("clipboard:pin", id, pinned),
  remove: (id) => ipcRenderer.invoke("clipboard:delete", id),
  clear: () => ipcRenderer.invoke("clipboard:clear"),
  close: () => ipcRenderer.invoke("clipboard:close"),
  openSettings: () => ipcRenderer.invoke("clipboard:open-settings"),
  settings: () => ipcRenderer.invoke("clipboard:settings"),
  saveSettings: (next) => ipcRenderer.invoke("clipboard:save-settings", next),
  onOpened: (fn) => ipcRenderer.on("clipboard:opened", () => fn()),
});
