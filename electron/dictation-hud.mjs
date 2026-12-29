import { BrowserWindow, screen } from "electron";

// Windows dictation's status bubble: a small window that never takes focus
// (focusable: false, shown inactive, clicks pass through), bottom center of
// the screen the pointer is on, so typing keeps going to the app in front.
export function dictationHud() {
  let win = null;
  const page = "data:text/html;charset=utf-8," + encodeURIComponent(
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'
    + '<body style="margin:0;background:transparent;font:13px Segoe UI,system-ui,sans-serif;overflow:hidden">'
    + '<div id="t" style="margin:4px;padding:9px 14px;border-radius:10px;background:rgba(24,24,27,.92);color:#fafafa;'
    + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div></body>');
  const ensure = () => {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      width: 460, height: 52, show: false, frame: false, transparent: true, resizable: false, movable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true);
    void win.loadURL(page);
    return win;
  };
  return {
    show(text) {
      const hud = ensure();
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      hud.setPosition(Math.round(workArea.x + (workArea.width - 460) / 2), Math.round(workArea.y + workArea.height - 52 - 24));
      const apply = () => hud.webContents.executeJavaScript(`document.getElementById("t").textContent = ${JSON.stringify(String(text))}`).catch(() => {});
      if (hud.webContents.isLoading()) hud.webContents.once("did-finish-load", apply);
      else void apply();
      if (!hud.isVisible()) hud.showInactive();
    },
    hide() {
      if (win && !win.isDestroyed()) win.hide();
    },
  };
}
