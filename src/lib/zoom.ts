// View menu zoom (electron/menu.mjs sends "app:zoom"): while Settings is
// open the shortcut scales only the dialog (CSS zoom on its root), otherwise
// the whole page (real webContents zoom via "app:set-zoom", so Watch-Along's
// getZoomFactor math in electron/watch-capture.mjs stays right). Both levels
// persist in localStorage, as does the Settings dialog's resized size.
export type ZoomDirection = "in" | "out" | "reset";
export const ZOOM_MIN = 0.7;
export const ZOOM_MAX = 1.6;
export const ZOOM_STEP = 0.1;
export const APP_ZOOM_KEY = "atomic.appZoom";
export const SETTINGS_ZOOM_KEY = "atomic.settingsZoom";
export const SETTINGS_SIZE_KEY = "atomic.settingsSize";
/** Fired on window when the Settings-scoped level changed. */
export const SETTINGS_ZOOM_EVENT = "atomic:settings-zoom";

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 10) / 10));
}

export function zoomAfter(current: number, direction: ZoomDirection): number {
  if (direction === "reset") return 1;
  return clampZoom(clampZoom(current) + (direction === "in" ? ZOOM_STEP : -ZOOM_STEP));
}

export function readZoom(key: string): number {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return clampZoom(raw == null ? 1 : Number(raw));
  } catch {
    return 1;
  }
}

function store(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch { /* storage can be disabled; the preference just does not persist */ }
}

/** One View-menu zoom step on the right scope, persisted. Returns the level. */
export function applyMenuZoom(direction: ZoomDirection, settingsOpen: boolean,
  apply: { settings(level: number): void; app(level: number): void }): number {
  const key = settingsOpen ? SETTINGS_ZOOM_KEY : APP_ZOOM_KEY;
  const level = zoomAfter(readZoom(key), direction);
  store(key, String(level));
  (settingsOpen ? apply.settings : apply.app)(level);
  return level;
}

/** The persisted Settings dialog size, or null when there is none usable. */
export function readSettingsSize(): { w: number; h: number } | null {
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { w?: unknown; h?: unknown };
    const w = Number(parsed.w);
    const h = Number(parsed.h);
    return Number.isFinite(w) && Number.isFinite(h) && w >= 320 && h >= 280 ? { w: Math.round(w), h: Math.round(h) } : null;
  } catch {
    return null;
  }
}

/** The Settings dialog's view: restores the Settings-scoped zoom and follows
 * its changes, enables native resizing and persists the size (unzoomed, so
 * the two scales never multiply). Returns the cleanup. */
export function settingsDialogView(dialog: HTMLElement | null): () => void {
  if (!dialog) return () => {};
  const applyZoom = () => {
    dialog.style.zoom = String(readZoom(SETTINGS_ZOOM_KEY));
  };
  applyZoom();
  window.addEventListener(SETTINGS_ZOOM_EVENT, applyZoom);
  dialog.style.resize = "both";
  dialog.style.minWidth = "320px";
  dialog.style.minHeight = "280px";
  const size = readSettingsSize();
  if (size) {
    dialog.style.width = `${size.w}px`;
    dialog.style.height = `${size.h}px`;
    dialog.style.maxWidth = "calc(100vw - 24px)";
    dialog.style.maxHeight = "calc(100dvh - 24px)";
  }
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    if (window.innerWidth < 640) return; // below sm the dialog is full-width; keep the remembered size
    const rect = dialog.getBoundingClientRect();
    const zoom = readZoom(SETTINGS_ZOOM_KEY);
    store(SETTINGS_SIZE_KEY, JSON.stringify({ w: Math.round(rect.width / zoom), h: Math.round(rect.height / zoom) }));
  });
  observer?.observe(dialog);
  return () => {
    window.removeEventListener(SETTINGS_ZOOM_EVENT, applyZoom);
    observer?.disconnect();
  };
}
