import { describe, expect, it, vi } from "vitest";
import { PAW_FOCUS_SYNC_MIN_GAP_MS, startPawFocusSync, type FocusTarget } from "./paw-focus-sync";

function fakeWindow() {
  const listeners = new Set<() => void>();
  const target: FocusTarget = {
    addEventListener: (_type, listener) => { listeners.add(listener); },
    removeEventListener: (_type, listener) => { listeners.delete(listener); },
  };
  return { target, focus: () => { for (const listener of listeners) listener(); }, count: () => listeners.size };
}

describe("PAW sync on window focus", () => {
  it("syncs when the window gets focus, throttled, and stops after cleanup", async () => {
    const win = fakeWindow();
    const sync = vi.fn(async () => undefined);
    let clock = 1_000_000;
    const stop = startPawFocusSync(win.target, sync, () => clock);
    win.focus();
    expect(sync).toHaveBeenCalledTimes(1);
    clock += 1_000;
    win.focus();
    expect(sync).toHaveBeenCalledTimes(1);
    clock += PAW_FOCUS_SYNC_MIN_GAP_MS;
    win.focus();
    expect(sync).toHaveBeenCalledTimes(2);
    stop();
    expect(win.count()).toBe(0);
    clock += PAW_FOCUS_SYNC_MIN_GAP_MS;
    win.focus();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it("ignores a failed sync", async () => {
    const win = fakeWindow();
    const stop = startPawFocusSync(win.target, async () => { throw new Error("offline"); }, () => 5);
    expect(() => win.focus()).not.toThrow();
    await Promise.resolve();
    stop();
  });
});
