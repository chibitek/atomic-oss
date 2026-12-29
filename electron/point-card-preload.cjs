// Preload for Show and tell's input only (electron/point-card.html). What arrives before the page listens is kept.
const { contextBridge, ipcRenderer } = require("electron");

const waiting = [];
let listener = null;
for (const kind of ["setup", "capture", "question", "words", "sent", "reply", "error", "reset"]) {
  ipcRenderer.on(`point-card:${kind}`, (_event, value) => {
    if (listener) listener(kind, value);
    else waiting.push([kind, value]);
  });
}
const number = value => (typeof value === "number" && Number.isFinite(value) ? value : 0);

contextBridge.exposeInMainWorld("pointCard", {
  listen: callback => {
    listener = (kind, value) => callback(kind, value);
    for (const [kind, value] of waiting.splice(0)) listener(kind, value);
  },
  close: () => ipcRenderer.send("point-card:close"),
  size: (width, height) => ipcRenderer.send("point-card:size", { width: number(width), height: number(height) }),
  mode: busy => ipcRenderer.send("point-card:mode", { chat: true, busy: busy === true }),
  drag: (dx, dy) => ipcRenderer.send("point-card:drag", { dx: number(dx), dy: number(dy) }),
  send: (text, ids) => ipcRenderer.send("point-card:send", { text: String(text), ids: Array.isArray(ids) ? ids.filter(Number.isInteger) : [] }),
  allowScreen: () => ipcRenderer.send("point-card:allow-screen"),
  open: () => ipcRenderer.send("point-card:open"),
});
