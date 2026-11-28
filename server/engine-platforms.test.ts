import { describe, expect, it } from "vitest";
import { ENGINES_OFF_BY_PLATFORM, engineOnPlatform } from "../shared/engine-platforms.ts";
import { ALL_BUILT_IN_DRIVERS, builtInDriversFor } from "./drivers/builtIn.ts";
import { instanceConfigs, persistableInstanceConfigs } from "./config.ts";

const kinds = (platform: string) => builtInDriversFor(platform).map((driver) => driver.driverKind);

describe("Qwen is off on Windows for now (shared/engine-platforms.ts)", () => {
  it("lists exactly one engine switched off, Qwen on win32", () => {
    expect(ENGINES_OFF_BY_PLATFORM).toEqual({ win32: ["qwenAgent"] });
    expect(engineOnPlatform("qwenAgent", "win32")).toBe(false);
    expect(engineOnPlatform("qwenAgent", "darwin")).toBe(true);
    expect(engineOnPlatform("qwenAgent", "linux")).toBe(true);
    expect(engineOnPlatform("kimiAgent", "win32")).toBe(true);
  });

  it("does not register the Qwen driver on win32, so it has no Windows installer or release check", () => {
    expect(kinds("win32")).not.toContain("qwenAgent");
    const installsOnWindows = builtInDriversFor("win32").filter((driver) => driver.install?.command?.win32 || driver.install?.vendorScript?.win32);
    expect(installsOnWindows.map((driver) => driver.driverKind)).not.toContain("qwenAgent");
    // everything else is still there
    expect(kinds("win32")).toEqual(ALL_BUILT_IN_DRIVERS.map((driver) => driver.driverKind).filter((kind) => kind !== "qwenAgent"));
  });

  it("keeps Qwen registered, with its vendor installer, on macOS and Linux", () => {
    for (const platform of ["darwin", "linux"]) {
      expect(kinds(platform)).toEqual(ALL_BUILT_IN_DRIVERS.map((driver) => driver.driverKind));
      const qwen = builtInDriversFor(platform).find((driver) => driver.driverKind === "qwenAgent");
      expect(qwen?.install?.vendorScript?.[platform as "darwin" | "linux"]?.url).toMatch(/install-qwen-standalone\.sh$/);
    }
  });

  it("leaves Qwen out of the Windows fleet and engine list, default or saved", () => {
    expect(instanceConfigs({}, {}, new Map(), "win32")).not.toHaveProperty("qwen");
    expect(instanceConfigs({}, {}, new Map(), "darwin")).toHaveProperty("qwen.driver", "qwenAgent");
    expect(instanceConfigs({}, {}, new Map(), "linux")).toHaveProperty("qwen.driver", "qwenAgent");
    const saved = { instances: { claude: { driver: "claudeAgent" }, myQwen: { driver: "qwenAgent", displayName: "My Qwen" } } };
    expect(Object.values(instanceConfigs(saved, {}, new Map(), "win32")).map((entry) => entry.driver)).not.toContain("qwenAgent");
    expect(instanceConfigs(saved, {}, new Map(), "darwin")).toHaveProperty("myQwen.displayName", "My Qwen");
  });

  it("never erases a saved Qwen entry from config.json when Windows saves the fleet", () => {
    const saved = { instances: { claude: { driver: "claudeAgent" }, myQwen: { driver: "qwenAgent", displayName: "My Qwen", config: { cli: "qwen" } } } };
    expect(persistableInstanceConfigs(saved, "win32").myQwen).toEqual({ driver: "qwenAgent", displayName: "My Qwen", config: { cli: "qwen" } });
  });
});
