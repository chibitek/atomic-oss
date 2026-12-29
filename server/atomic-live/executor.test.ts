// Instant steps reach Cua Driver through the same input mapping the phone's
// remote control uses, and wait for the screen to change between steps.
import { describe, expect, it } from "vitest";
import { executeSteps, stepInput, STEP_SETTLE_MS } from "./executor.ts";

describe("stepInput", () => {
  it("maps steps to remote input", () => {
    expect(stepInput({ type: "type", text: "hi" })).toEqual({ type: "type", text: "hi" });
    expect(stepInput({ type: "key", key: "t", modifiers: ["cmd", "shift"] })).toEqual({ type: "key", key: "t", modifiers: ["cmd", "shift"] });
    expect(stepInput({ type: "scroll", direction: "down", amount: 50 }, { width: 1000, height: 801 }))
      .toEqual({ type: "scroll", x: 500, y: 400, direction: "down", amount: 20 });
  });

  it("refuses to scroll on an unknown screen", () => {
    expect(() => stepInput({ type: "scroll", direction: "up", amount: 1 }, null)).toThrow(/screen's size/);
  });
});

describe("executeSteps", () => {
  it("calls the driver once per step and waits for a change between steps", async () => {
    const calls: Array<[string, unknown]> = [];
    const waits: number[] = [];
    await executeSteps(async (tool, args) => {
      if (tool === "list_apps") return { apps: [{ pid: 42, active: true }, { pid: 7 }] };
      calls.push([tool, args]);
      return {};
    }, [
      { type: "key", key: "space", modifiers: ["cmd"] },
      { type: "type", text: "Safari" },
      { type: "key", key: "return", modifiers: [] },
    ], { platform: "darwin", waitForChange: async (_since, timeout) => { waits.push(timeout); return true; }, now: () => 1 });
    expect(calls).toEqual([
      ["press_key", { pid: 42, key: "space", modifiers: ["cmd"] }],
      ["type_text", { pid: 42, text: "Safari" }],
      ["press_key", { pid: 42, key: "return", modifiers: [] }],
    ]);
    expect(waits).toEqual([STEP_SETTLE_MS, STEP_SETTLE_MS]);
  });

  it("stops at the first driver failure", async () => {
    let count = 0;
    await expect(executeSteps(async () => { count++; throw new Error("driver down"); }, [
      { type: "type", text: "a" },
      { type: "type", text: "b" },
    ], { platform: "darwin" })).rejects.toThrow("driver down");
    expect(count).toBe(1);
  });
});

describe("open-app step", () => {
  it("launches, then raises the exact window: one fast path, no Spotlight", async () => {
    const calls: Array<[string, unknown]> = [];
    await executeSteps(async (tool, args) => {
      calls.push([tool, args]);
      return tool === "launch_app" ? { pid: 77, windows: [{ pid: 77, window_id: 5, on_screen: true }] } : {};
    }, [{ type: "open-app", app: "Calculator" }], { platform: "darwin" });
    expect(calls).toEqual([
      ["launch_app", { name: "Calculator" }],
      ["bring_to_front", { pid: 77, window_id: 5 }],
    ]);
  });

  it("polls list_windows when the launch answer has no window yet", async () => {
    const calls: string[] = [];
    let polls = 0;
    await executeSteps(async (tool) => {
      calls.push(tool);
      if (tool === "launch_app") return { structuredContent: { pid: 9, windows: [] } };
      if (tool === "list_windows") return { windows: ++polls < 2 ? [] : [{ pid: 9, window_id: 3 }] };
      return {};
    }, [{ type: "open-app", app: "Notes" }], { platform: "darwin" });
    expect(calls).toEqual(["launch_app", "list_windows", "list_windows", "bring_to_front"]);
  });

  it("refuses when the app never reports a pid", async () => {
    await expect(executeSteps(async () => ({}), [{ type: "open-app", app: "Nope" }], { platform: "darwin" })).rejects.toThrow(/could not open Nope/);
  });
});
