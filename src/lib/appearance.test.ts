import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function setup(saved?: string) {
  const values = new Map<string, string>();
  if (saved) values.set("omb-skin", saved);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const dataset: Record<string, string> = {};
  vi.stubGlobal("document", { documentElement: { dataset } });
  const changes = new EventTarget();
  const media = { matches: true, addEventListener: changes.addEventListener.bind(changes), removeEventListener: changes.removeEventListener.bind(changes) };
  vi.stubGlobal("window", { matchMedia: () => media, dispatchEvent: vi.fn() });
  return { values, dataset, media, changes, theme: await import("./skins") };
}

describe("appearance", () => {
  it("defaults to light even when the OS is dark", async () => {
    const { theme, dataset } = await setup();
    const stop = theme.initializeAppearance();
    expect(dataset.skin).toBe("daylight");
    expect(theme.readAppearance()).toBe("light");
    stop();
  });

  it("preserves an existing deliberate dark choice", async () => {
    const { theme, dataset } = await setup("foundry");
    theme.initializeAppearance()();
    expect(dataset.skin).toBe("foundry");
    expect(theme.readAppearance()).toBe("dark");
  });

  it("follows system changes only in System mode and detaches the listener", async () => {
    const { theme, dataset, media, changes, values } = await setup();
    const stop = theme.initializeAppearance();
    theme.applyAppearance("system");
    expect(dataset.skin).toBe("midnight");
    expect(values.get("atomic-appearance")).toBe("system");
    media.matches = false;
    changes.dispatchEvent(new Event("change"));
    expect(dataset.skin).toBe("daylight");
    theme.applyAppearance("dark");
    changes.dispatchEvent(new Event("change"));
    expect(dataset.skin).toBe("midnight");
    theme.applyAppearance("system");
    stop();
    media.matches = true;
    changes.dispatchEvent(new Event("change"));
    expect(dataset.skin).toBe("daylight");
  });

  it("restores persisted System and lets a skin selection override it", async () => {
    const { theme, dataset, values } = await setup();
    values.set("atomic-appearance", "system");
    theme.initializeAppearance()();
    expect(dataset.skin).toBe("midnight");
    theme.applySkin("linen");
    expect(theme.readAppearance()).toBe("light");
    expect(values.get("atomic-appearance")).toBe("light");
  });
});
