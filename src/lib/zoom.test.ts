import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_ZOOM_KEY, SETTINGS_SIZE_KEY, SETTINGS_ZOOM_EVENT, SETTINGS_ZOOM_KEY,
  applyMenuZoom, clampZoom, readSettingsSize, readZoom, settingsDialogView, zoomAfter,
} from "./zoom";

const stored = new Map<string, string>();

beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("zoom levels", () => {
  it("clamps to the 0.7 to 1.6 range in steps of 0.1", () => {
    expect(clampZoom(2)).toBe(1.6);
    expect(clampZoom(0.5)).toBe(0.7);
    expect(clampZoom(1.26)).toBe(1.3);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(zoomAfter(1, "in")).toBe(1.1);
    expect(zoomAfter(1, "out")).toBe(0.9);
    expect(zoomAfter(1.3, "reset")).toBe(1);
    expect(zoomAfter(1.6, "in")).toBe(1.6);
    expect(zoomAfter(0.7, "out")).toBe(0.7);
  });
});

describe("applyMenuZoom", () => {
  it("scopes the zoom to Settings while it is open, and persists it", () => {
    const settings = vi.fn();
    const app = vi.fn();
    expect(applyMenuZoom("in", true, { settings, app })).toBe(1.1);
    expect(settings).toHaveBeenCalledWith(1.1);
    expect(app).not.toHaveBeenCalled();
    expect(readZoom(SETTINGS_ZOOM_KEY)).toBe(1.1);
    expect(readZoom(APP_ZOOM_KEY)).toBe(1);
  });

  it("zooms the app when Settings is closed, and persists it independently", () => {
    const settings = vi.fn();
    const app = vi.fn();
    applyMenuZoom("in", true, { settings, app });
    expect(applyMenuZoom("out", false, { settings, app })).toBe(0.9);
    expect(app).toHaveBeenCalledWith(0.9);
    expect(readZoom(APP_ZOOM_KEY)).toBe(0.9);
    expect(readZoom(SETTINGS_ZOOM_KEY)).toBe(1.1);
    applyMenuZoom("reset", false, { settings, app });
    expect(readZoom(APP_ZOOM_KEY)).toBe(1);
    expect(readZoom(SETTINGS_ZOOM_KEY)).toBe(1.1);
  });
});

describe("settingsDialogView", () => {
  const listeners = new Map<string, () => void>();
  const fakeWindow = () => vi.stubGlobal("window", {
    innerWidth: 1280,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  const dialog = () => ({ style: {} as Record<string, string>, getBoundingClientRect: () => ({ width: 0, height: 0 }) }) as unknown as HTMLElement;

  it("restores the persisted zoom and size and makes the dialog resizable", () => {
    fakeWindow();
    stored.set(SETTINGS_ZOOM_KEY, "1.3");
    stored.set(SETTINGS_SIZE_KEY, JSON.stringify({ w: 900, h: 650 }));
    const el = dialog();
    const detach = settingsDialogView(el);
    expect(el.style.zoom).toBe("1.3");
    expect(el.style.resize).toBe("both");
    expect(el.style.minWidth).toBe("320px");
    expect(el.style.width).toBe("900px");
    expect(el.style.height).toBe("650px");
    expect(el.style.maxWidth).toBe("calc(100vw - 24px)");
    detach();
  });

  it("follows settings zoom changes until detached", () => {
    fakeWindow();
    const el = dialog();
    const detach = settingsDialogView(el);
    expect(el.style.zoom).toBe("1");
    stored.set(SETTINGS_ZOOM_KEY, "0.8");
    listeners.get(SETTINGS_ZOOM_EVENT)!();
    expect(el.style.zoom).toBe("0.8");
    detach();
    expect(listeners.has(SETTINGS_ZOOM_EVENT)).toBe(false);
  });

  it("rejects a stored size that is missing or too small", () => {
    expect(readSettingsSize()).toBeNull();
    stored.set(SETTINGS_SIZE_KEY, JSON.stringify({ w: 100, h: 650 }));
    expect(readSettingsSize()).toBeNull();
    stored.set(SETTINGS_SIZE_KEY, "not json");
    expect(readSettingsSize()).toBeNull();
    stored.set(SETTINGS_SIZE_KEY, JSON.stringify({ w: 901.4, h: 650 }));
    expect(readSettingsSize()).toEqual({ w: 901, h: 650 });
  });
});
