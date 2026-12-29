import { afterEach, describe, expect, it, vi } from "vitest";
import { providerReloadKeys } from "./config.ts";
import { classifyFleetChange, createFleetReloader, fleetValues } from "./fleet-reload.ts";

function classify(before: object, patch: object, after: object) {
  return classifyFleetChange(patch, fleetValues(before, patch), after);
}

describe("classifyFleetChange", () => {
  it("leaves fleet-neutral saves alone, including MCP servers and GOD MODE", () => {
    expect(classify({}, { language: "de" }, { language: "de" })).toBe("none");
    expect(providerReloadKeys({ mcpServers: {}, godMode: false })).toEqual([]);
  });

  it("waits for running turns when a key is added or a setting changes", () => {
    expect(classify({}, { xai: { key: "xai-new" } }, { xai: { key: "xai-new" } })).toBe("whenIdle");
    expect(classify({ addons: { impeccable: false } }, { addons: { impeccable: true } }, { addons: { impeccable: true } })).toBe("whenIdle");
  });

  it("applies at once when a key is removed or replaced", () => {
    expect(classify({ xai: { key: "xai-old" } }, { xai: { key: "" } }, { xai: { key: "" } })).toBe("now");
    expect(classify({ xai: { key: "xai-old" } }, { xai: { key: "xai-new" } }, { xai: { key: "xai-new" } })).toBe("now");
    expect(classify(
      { openaiCompat: { key: "sk-old", baseUrl: "https://a.example" } },
      { openaiCompat: { baseUrl: "https://b.example" } },
      { openaiCompat: { key: "sk-old", baseUrl: "https://b.example" } },
    )).toBe("now");
  });

  it("does not treat an untouched section as removed", () => {
    expect(classify(
      { xai: { key: "xai-old" }, mistral: { key: "m-old" } },
      { mistral: { key: "m-old" }, addons: { impeccable: true } },
      { xai: { key: "xai-old" }, mistral: { key: "m-old" }, addons: { impeccable: true } },
    )).toBe("whenIdle");
  });
});

describe("createFleetReloader", () => {
  afterEach(() => vi.useRealTimers());

  function rig() {
    const state = { busy: true, locked: false, reloads: 0 };
    const reloader = createFleetReloader({
      busy: () => state.busy,
      lock: () => !state.locked && (state.locked = true),
      unlock: () => { state.locked = false; },
      reload: async () => { state.reloads += 1; },
      pollMs: 1_000,
    });
    return { state, reloader };
  }

  it("keeps a running turn alive and rebuilds once it finishes", async () => {
    vi.useFakeTimers();
    const { state, reloader } = rig();
    reloader.requestWhenIdle(["xai"]);
    reloader.requestWhenIdle(["addons"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.reloads).toBe(0);
    expect(reloader.pending()).toBe(true);

    state.busy = false;
    expect(reloader.nudge()).toBe(true);
    await reloader.settled();
    expect(state.reloads).toBe(1);
    expect(state.locked).toBe(false);
    expect(reloader.pending()).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.reloads).toBe(1);
  });

  it("picks up the rebuild on its own poll when no turn end nudges it", async () => {
    vi.useFakeTimers();
    const { state, reloader } = rig();
    reloader.requestWhenIdle(["xai"]);
    state.busy = false;
    state.locked = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.reloads).toBe(0);
    state.locked = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.reloads).toBe(1);
  });

  it("applies a removal immediately and drops the pending rebuild", async () => {
    vi.useFakeTimers();
    const { state, reloader } = rig();
    reloader.requestWhenIdle(["addons"]);
    await reloader.applyNow();
    expect(state.reloads).toBe(1);
    expect(reloader.pending()).toBe(false);
    state.busy = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.reloads).toBe(1);
  });
});

describe("applyWhenIdle", () => {
  it("rebuilds during the save when no turn is running, so the next turn sees it", async () => {
    let reloads = 0;
    const reloader = createFleetReloader({ busy: () => false, lock: () => true, unlock: () => {}, reload: async () => { reloads += 1; } });
    await reloader.applyWhenIdle(["box"]);
    expect(reloads).toBe(1);
    expect(reloader.pending()).toBe(false);
  });

  it("defers while a turn is running", async () => {
    let reloads = 0;
    const reloader = createFleetReloader({ busy: () => true, lock: () => true, unlock: () => {}, reload: async () => { reloads += 1; } });
    await reloader.applyWhenIdle(["box"]);
    expect(reloads).toBe(0);
    expect(reloader.pending()).toBe(true);
  });
});
