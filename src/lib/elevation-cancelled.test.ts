import { describe, expect, it } from "vitest";
import { isElevationCancelled } from "./elevation-cancelled";
import { setWorkspaceGodMode, type ConfigStatus } from "@/state/store";

describe("isElevationCancelled", () => {
  it("recognises the desktop cancel through Electron's invoke prefix", () => {
    expect(isElevationCancelled(new Error(
      "Error invoking remote method 'approvals:set-god-mode': ElevationCancelledError: Cancelled. Nothing was changed. [elevation-cancelled]",
    ))).toBe(true);
    expect(isElevationCancelled("Cancelled. Nothing was changed. [elevation-cancelled]")).toBe(true);
  });

  it("leaves real failures visible", () => {
    expect(isElevationCancelled(new Error("The embedded bot server is unavailable"))).toBe(false);
    expect(isElevationCancelled(undefined)).toBe(false);
    expect(isElevationCancelled({ message: "[elevation-cancelled]" })).toBe(false);
  });
});

describe("setWorkspaceGodMode", () => {
  const config = { godMode: { enabled: false } } as unknown as ConfigStatus;
  const request = async <T,>() => config as T;

  it("treats a cancelled desktop confirmation as no change, not a failure", async () => {
    const bridge = { setGodMode: async () => { throw new Error("Error invoking remote method 'approvals:set-god-mode': ElevationCancelledError: Cancelled. Nothing was changed. [elevation-cancelled]"); } };
    await expect(setWorkspaceGodMode(true, bridge, request)).resolves.toBe(config);
  });

  it("still reports a real failure", async () => {
    const bridge = { setGodMode: async () => { throw new Error("The embedded bot server is unavailable"); } };
    await expect(setWorkspaceGodMode(true, bridge, request)).rejects.toThrow("unavailable");
  });
});
