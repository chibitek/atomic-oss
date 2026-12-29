import { describe, expect, it, vi } from "vitest";

import { readComputerPanelView, writeComputerPanelView } from "./computer-panel-view";

describe("computer panel view persistence", () => {
  it("restores the browser for the same bot after the expanded workspace closes", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    writeComputerPanelView("sprout", "browser", storage);

    expect(readComputerPanelView("sprout", storage)).toBe("browser");
    expect(readComputerPanelView("another-bot", storage)).toBe("computer");
  });

  it("falls back safely for stale values or blocked storage", () => {
    expect(readComputerPanelView("sprout", { getItem: () => "unknown" })).toBe("computer");
    expect(readComputerPanelView("sprout", { getItem: () => { throw new Error("blocked"); } })).toBe("computer");

    const setItem = vi.fn(() => { throw new Error("blocked"); });
    expect(() => writeComputerPanelView("sprout", "browser", { setItem })).not.toThrow();
  });

  it("remembers a bot's routines tab without changing another bot's view", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    writeComputerPanelView("scout", "routines", storage);
    expect(readComputerPanelView("scout", storage)).toBe("routines");
    expect(readComputerPanelView("other", storage)).toBe("computer");
  });

  it("remembers the terminal tab", () => {
    expect(readComputerPanelView("scout", { getItem: () => "terminal" })).toBe("terminal");
  });
});

describe("computer panel tab requests from the composer menu", () => {
  it("remembers a requested tab until the panel takes it, once", async () => {
    const { requestComputerPanelView, takeRequestedComputerPanelView } = await import("./computer-panel-view");
    expect(takeRequestedComputerPanelView("rio")).toBeNull();
    requestComputerPanelView("rio", "terminal");
    expect(takeRequestedComputerPanelView("other")).toBeNull();
    expect(takeRequestedComputerPanelView("rio")).toBe("terminal");
    expect(takeRequestedComputerPanelView("rio")).toBeNull();
  });
});
