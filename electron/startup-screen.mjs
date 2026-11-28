import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ANIMATED_CHIBI_MARK_CSS, animatedChibiMarkSvg } from './animated-chibi-mark.mjs';

/** Chibi's art for the animated mark: the same image the app's own
 * AnimatedChibiMark uses, else the app icon. Missing art never blocks startup. */
export function startupArtPath(candidates, iconPath) {
  return candidates.find((candidate) => { try { return fs.statSync(candidate).isFile(); } catch { return false; } }) ?? iconPath;
}

export function startupScreenHtml(iconPath, { artPath = iconPath, now = Date.now() } = {}) {
  const art = fs.readFileSync(artPath).toString('base64');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>Atomic</title><style>
  *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Segoe UI,system-ui,sans-serif;color:#004f71;background:transparent;color-scheme:light}
  main{height:100%;position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px solid #ffffffcc;border-radius:20px;background:linear-gradient(145deg,#ffffffed,#ffffffe0);box-shadow:inset 0 1px 0 #fff,0 12px 40px #004f711a;backdrop-filter:blur(24px) saturate(150%);-webkit-app-region:drag}
  .chibi-mark{margin-bottom:8px;user-select:none}${ANIMATED_CHIBI_MARK_CSS}
  h1{font-size:25px;line-height:1.25;font-weight:600;letter-spacing:-.6px;margin:0 0 22px}
  .status{display:flex;align-items:center;gap:9px;color:#626365;font-size:12px;line-height:18px}
  .spinner{width:13px;height:13px;border-radius:50%;border:1.5px solid #004f7126;border-top-color:#004f71;animation:spin .9s linear infinite}
  button{position:absolute;right:13px;top:13px;width:30px;height:30px;display:grid;place-items:center;padding:0;color:#626365;border:0;border-radius:7px;background:transparent;cursor:pointer;-webkit-app-region:no-drag}
  button:hover{color:#004f71;background:#004f710d}button:focus-visible{outline:2px solid #1686ff;outline-offset:2px}button svg{pointer-events:none}
  @keyframes spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.spinner{animation:none;border-color:#004f71}}
  </style></head><body><main><button aria-label="Close" onclick="window.startupScreen.close()"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>${animatedChibiMarkSvg({ size: 130, artHref: `data:image/png;base64,${art}`, now })}<h1>Atomic</h1><div class="status" role="status"><span class="spinner" aria-hidden="true"></span>Opening your workspace…</div></main></body></html>`;
}

export function createStartupScreen({
  BrowserWindow, iconPath, artPath = iconPath, platform = process.platform, isQuitting, onQuit,
  onHide, isHidden = () => false, onShow, onFinished,
}) {
  let disposed = false, revealed = false, fallback, resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const splash = new BrowserWindow({
    width: 440, height: 300, resizable: false, maximizable: false,
    fullscreenable: false, frame: false, transparent: true,
    backgroundColor: "#00ffffff", show: false, icon: iconPath,
    ...(platform === "darwin" ? { vibrancy: "under-window", visualEffectState: "active" } : {}),
    title: "Atomic", autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      preload: fileURLToPath(new URL("./startup-screen-preload.cjs", import.meta.url)),
    },
  });
  splash.setMenu(null);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(fallback);
    resolveReady();
    if (!splash.isDestroyed()) splash.destroy();
    onFinished?.();
  };
  splash.on("close", event => {
    if (disposed || isQuitting()) return;
    event.preventDefault();
    if (platform === "win32" && onHide) onHide(splash);
    else onQuit();
  });
  // Renderer window.close() bypasses BrowserWindow's cancellable close path.
  // This dedicated, unprivileged bridge requests the native path instead.
  splash.webContents.on("ipc-message", (_event, channel) => {
    if (channel === "startup-screen:close" && !disposed) splash.close();
  });
  splash.once("ready-to-show", () => {
    if (!disposed && !isQuitting()) { clearTimeout(fallback); splash.show(); resolveReady(); }
  });
  splash.on("show", () => onShow?.(splash));
  splash.once("closed", resolveReady);
  // Server startup waits on ready. A failed loading renderer must not keep
  // it from ever reaching the main window's own bounded recovery path.
  splash.webContents.once("render-process-gone", dispose);
  fallback = setTimeout(dispose, 10_000);
  fallback.unref?.();
  void splash.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(startupScreenHtml(iconPath, { artPath })))
    .catch(dispose);
  const attach = (win, { maximized = false } = {}) => {
    const reveal = () => {
      if (revealed || win.isDestroyed() || isQuitting()) return;
      revealed = true;
      const minimized = !splash.isDestroyed() && splash.isMinimized();
      if (isHidden()) {
        win.setSkipTaskbar(true);
        win.hide();
        if (maximized) win.once("show", () => win.maximize());
      } else {
        if (maximized) win.maximize();
        if (minimized) { win.showInactive(); win.minimize(); }
        else { win.show(); win.focus(); }
      }
      dispose();
    };
    // React must mount before the loading window gives way to the workspace.
    // Error pages have no React root and can be shown immediately.
    win.webContents.on("did-finish-load", () => {
      if (revealed || win.isDestroyed() || isQuitting()) return;
      void win.webContents.executeJavaScript(`new Promise(resolve => {
        const root = document.getElementById('root');
        if (!root || root.childElementCount) { resolve(); return; }
        const observer = new MutationObserver(() => {
          if (root.childElementCount) { observer.disconnect(); resolve(); }
        });
        observer.observe(root, { childList: true });
      })`).then(reveal).catch(reveal);
    });
    win.webContents.once("render-process-gone", reveal);
    win.once("show", () => { if (!revealed) { revealed = true; dispose(); } });
    win.once("closed", dispose);
    // Preserve a bounded recovery path if the renderer fails to mount.
    fallback = setTimeout(reveal, 10_000);
    fallback.unref?.();
  };
  return { ready, attach, dispose, window: splash };
}
