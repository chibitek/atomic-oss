// Clipboard history (docs/chibitek/clipboard-history.md): polls the system
// clipboard, keeps an encrypted local history, and opens a palette from the
// menu bar / tray or Cmd/Ctrl+Shift+V while capture is on. Capture starts
// paused; Nexus sync and bot access start off. macOS and Windows only:
// elsewhere the source app of a copy is unknown, and an unattributed copy is
// never stored.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { privateClipboard, readClipboardSnapshot } from './clipboard-policy.mjs';
import { analyzeText, createLocalModelAction } from './text-analysis.mjs';
import { openClipboardStore } from './clipboard-store.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
export const POLL_MS = 500;
export const SHORTCUT = 'CommandOrControl+Shift+V';

/** Holds the picker hotkey only while capture is on, so a paused history
 * never claims Cmd/Ctrl+Shift+V from the rest of the system (Paste and Match
 * Style on macOS). Returns whether Atomic now holds the shortcut. */
export function syncClipboardShortcut(globalShortcut, paused, open, { shortcut = SHORTCUT, log = () => {} } = {}) {
  if (paused) { globalShortcut.unregister(shortcut); return false; }
  if (globalShortcut.isRegistered(shortcut) || globalShortcut.register(shortcut, open)) return true;
  log(`clipboard shortcut ${shortcut} is taken by another app`);
  return false;
}

/** The app in front when the copy happened: bundle id and display name. */
export async function frontmostApp(platform = process.platform) {
  try {
    if (platform === 'darwin') {
      const asn = (await run('lsappinfo', ['front'], { timeout: 2000 })).stdout.trim();
      const info = (await run('lsappinfo', ['info', '-only', 'bundleid', '-only', 'name', asn], { timeout: 2000 })).stdout;
      const app = /bundleID="([^"]+)"/.exec(info)?.[1];
      return app ? { app, name: /^"([^"]*)"/m.exec(info)?.[1] ?? '' } : null;
    }
    if (platform === 'win32') {
      const script = 'Add-Type -Name W -Namespace A -MemberDefinition \'[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p);\'; $p=0; [void][A.W]::GetWindowThreadProcessId([A.W]::GetForegroundWindow(), [ref]$p); $x=Get-Process -Id $p; "$($x.ProcessName)|$($x.Description)"';
      const [app, name] = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 4000, windowsHide: true })).stdout.trim().split('|');
      return app ? { app: app.toLowerCase(), name: name ?? '' } : null;
    }
  } catch { /* unknown source: the policy refuses the copy */ }
  return null;
}

/** Change detector that never reads a private copy's content. */
export function clipboardSignature(clipboard) {
  const formats = clipboard.availableFormats().join(',');
  if (privateClipboard(clipboard)) return `private:${formats}`;
  const hash = createHash('sha256').update(formats).update('\0').update(clipboard.readText());
  // ponytail: hashes the image bitmap each poll while an image is on the
  // clipboard; switch to the native change count if large images cost too much.
  if (formats.includes('image/')) hash.update(clipboard.readImage().toBitmap());
  return hash.digest('hex');
}

export async function pasteIntoFrontApp(platform, target) {
  if (platform === 'darwin') {
    const activate = target ? `tell application id "${target.replace(/[^A-Za-z0-9.-]/g, '')}" to activate\ndelay 0.1\n` : '';
    await run('osascript', ['-e', `${activate}tell application "System Events" to keystroke "v" using command down`], { timeout: 5000 });
  } else if (platform === 'win32') {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; Start-Sleep -Milliseconds 120; [System.Windows.Forms.SendKeys]::SendWait("^v")'], { timeout: 5000, windowsHide: true });
  }
}

/** The capture loop, separate from Electron so tests can drive it. */
export function createCaptureLoop({ clipboard, store, source = () => frontmostApp(), log = () => {} }) {
  let last = clipboardSignature(clipboard); // whatever is there at start is not a new copy
  let busy = false;
  return {
    async tick() {
      if (busy) return null;
      busy = true;
      try {
        const signature = clipboardSignature(clipboard);
        if (signature === last) return null;
        last = signature;
        const settings = store.settings();
        if (settings.paused || signature.startsWith('private:')) return null;
        const from = await source();
        if (clipboardSignature(clipboard) !== signature) return null; // changed again; next tick takes it
        const clip = readClipboardSnapshot({ clipboard, source: from, excludedApps: settings.excludedApps });
        return clip ? store.add(clip) : null;
      } catch (error) {
        log(`clipboard capture failed: ${error?.message ?? error}`);
        return null;
      } finally { busy = false; }
    },
    /** Self-copy marker: what Atomic itself puts on the clipboard is never captured. */
    markOwnWrite() { last = clipboardSignature(clipboard); },
  };
}

const publicClip = c => ({ id: c.id, text: c.text.slice(0, 20_000), image: c.png ? `data:image/png;base64,${c.png}` : null,
  source: c.source, pinned: c.pinned, usedAt: c.usedAt, bytes: c.bytes });

export function startClipboardHistory({ electron, userData, tray, iconPath, log = () => {}, onOpenSettings = () => {}, isSettingsSender = () => false, textHelper = null, modelSettings = () => null, modelRequest = null }) {
  const { BrowserWindow, Menu, Tray, clipboard, globalShortcut, ipcMain, nativeImage, safeStorage, screen } = electron;
  if (!['darwin', 'win32'].includes(process.platform)) return null;
  if (!safeStorage.isEncryptionAvailable()) { log('clipboard history off: no OS keychain'); return null; }
  const store = openClipboardStore(path.join(userData, 'clipboard'), {
    wrapKey: key => safeStorage.encryptString(key.toString('base64')),
    unwrapKey: blob => Buffer.from(safeStorage.decryptString(blob), 'base64'),
  });
  const modelAction = modelRequest ? createLocalModelAction(modelSettings, modelRequest) : null;
  const loop = createCaptureLoop({ clipboard, store, log });
  const timer = setInterval(() => void loop.tick(), POLL_MS);
  let palette = null;
  let target = null;

  function open() {
    void frontmostApp().then(app => { if (app && !/chibitek\.atomic|electron/i.test(app.app)) target = app.app; });
    if (!palette || palette.isDestroyed()) {
      palette = new BrowserWindow({
        width: 560, height: 640, frame: false, resizable: false, show: false, skipTaskbar: true, alwaysOnTop: true,
        backgroundColor: '#101012', icon: iconPath, title: 'Clipboard History',
        webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(here, 'clipboard-preload.cjs') },
      });
      palette.on('blur', () => palette?.hide());
      void palette.loadFile(path.join(here, 'clipboard-palette.html'));
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    palette.setPosition(Math.round(workArea.x + (workArea.width - 560) / 2), Math.round(workArea.y + workArea.height / 4));
    palette.show();
    palette.focus();
    palette.webContents.send('clipboard:opened');
  }

  // Only the palette's own page may call these.
  const handle = (channel, fn, settingsOnly = false) => ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== palette?.webContents && !(settingsOnly && isSettingsSender(event))) throw new Error('not allowed');
    return fn(...args);
  });
  handle('clipboard:list', query => store.list({ query: typeof query === 'string' ? query.slice(0, 200) : '' }).map(publicClip));
  handle('clipboard:open-settings', () => { palette?.hide(); onOpenSettings(); });
  handle('clipboard:settings', () => store.settings(), true);
  handle('clipboard:save-settings', next => {
    // Nexus sync and bot access stay off until their privacy boundary ships.
    const { syncEnabled: _sync, botAccess: _bots, ...rest } = next ?? {};
    return saveSettings(rest);
  }, true);
  handle('clipboard:pin', (id, pinned) => store.pin(String(id), !!pinned));
  handle('clipboard:delete', id => store.remove(String(id)));
  handle('clipboard:clear', () => store.clear());
  handle('clipboard:close', () => palette?.hide());
  handle('clipboard:analyze', async (id, action = 'local') => {
    const clip = store.get(String(id));
    if (!clip?.text || clip.text.length > 20_000) throw new Error('Select a text clip up to 20,000 characters.');
    const local = await analyzeText(clip.text, textHelper);
    if (action === 'local') return { local };
    if (!['cleanup', 'normalize', 'summary', 'insights', 'actions'].includes(action)) throw new Error('Unknown text action.');
    if (!modelAction || clip.text.length > 4_000) return { local, text: null, reason: 'Model actions need text up to 4,000 characters and Dictation auto-correct enabled.' };
    try { return { local, ...await modelAction(clip.text, action) }; }
    catch { return { local, text: null, reason: 'The model is unavailable. Your original clip is unchanged.' }; }
  });
  handle('clipboard:copy-analysis', (text) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Invalid result.');
    clipboard.writeText(text);
    loop.markOwnWrite();
    return true;
  });
  handle('clipboard:paste', async id => {
    const clip = store.get(String(id));
    if (!clip) return false;
    clipboard.write({ text: clip.text, ...(clip.html ? { html: clip.html } : {}), ...(clip.png ? { image: nativeImage.createFromBuffer(Buffer.from(clip.png, 'base64')) } : {}) });
    loop.markOwnWrite();
    store.touch(clip.id);
    palette.hide();
    try { await pasteIntoFrontApp(process.platform, target); } catch (error) { log(`clipboard paste keystroke failed: ${error?.message ?? error}`); }
    return true;
  });

  const menuItems = () => [
    { label: 'Clipboard History', accelerator: SHORTCUT, click: open },
    { label: store.settings().paused ? 'Resume Clipboard Capture' : 'Pause Clipboard Capture',
      click: () => saveSettings({ paused: !store.settings().paused }) },
  ];
  let ownTray = null;
  function refreshMenu() {
    if (!ownTray) tray?.setExtraItems?.(menuItems()); // the macOS menu is built on each right-click
  }
  const syncShortcut = () => syncClipboardShortcut(globalShortcut, store.settings().paused, open, { log });
  function saveSettings(next) {
    const saved = store.saveSettings(next);
    syncShortcut();
    refreshMenu();
    return saved;
  }
  if (process.platform === 'darwin') {
    const icon = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
    ownTray = new Tray(icon);
    ownTray.setToolTip('Atomic Clipboard History');
    ownTray.on('click', open);
    ownTray.on('right-click', () => ownTray.popUpContextMenu(Menu.buildFromTemplate(menuItems())));
  } else refreshMenu();
  syncShortcut();

  return {
    open, store,
    stop() { clearInterval(timer); globalShortcut.unregister(SHORTCUT); ownTray?.destroy(); store.close(); },
  };
}
