import { describe, expect, it } from "vitest";

import {
  MODE_LADDERS,
  assertEffectiveModeNotLooser,
  compareEffectiveMode,
  looserModeMessage,
} from "./approval-readback.ts";

describe("compareEffectiveMode", () => {
  it("accepts the same mode and any stricter one", () => {
    expect(compareEffectiveMode("vibeAgent", "accept-edits", "accept-edits").status).toBe("ok");
    expect(compareEffectiveMode("vibeAgent", "accept-edits", "ask").status).toBe("ok");
    expect(compareEffectiveMode("kimiAgent", "yolo", "default").status).toBe("ok");
    expect(compareEffectiveMode("droidAgent", "auto-high", "normal").status).toBe("ok");
  });

  it("flags every looser report", () => {
    expect(compareEffectiveMode("kimiAgent", "default", "yolo").status).toBe("looser");
    expect(compareEffectiveMode("droidAgent", "normal", "auto-low").status).toBe("looser");
    expect(compareEffectiveMode("vibeAgent", "ask", "auto-approve").status).toBe("looser");
    expect(compareEffectiveMode("qwenAgent", "auto-edit", "yolo").status).toBe("looser");
    expect(compareEffectiveMode("geminiAgent", "default", "yolo").status).toBe("looser");
  });

  it("is unverified when the engine is silent, names an unknown mode, or has no table", () => {
    expect(compareEffectiveMode("kimiAgent", "default", null).status).toBe("unverified");
    expect(compareEffectiveMode("kimiAgent", "default", "").status).toBe("unverified");
    expect(compareEffectiveMode("kimiAgent", "default", "someNewMode").status).toBe("unverified");
    expect(compareEffectiveMode("hermesAgent", "default", "default").status).toBe("ok");
    expect(compareEffectiveMode("hermesAgent", "default", "yolo").status).toBe("unverified");
  });

  it("orders each ladder with the loosest mode last", () => {
    for (const [name, ladder] of Object.entries(MODE_LADDERS)) {
      expect(Math.min(...Object.values(ladder)), name).toBe(0);
    }
  });
});

describe("assertEffectiveModeNotLooser", () => {
  it("throws a message that names what was asked and what ran", () => {
    expect(() => assertEffectiveModeNotLooser("Kimi", "kimiAgent", "default", "yolo"))
      .toThrow(looserModeMessage("Kimi", { status: "looser", requested: "default", reported: "yolo" }));
    expect(assertEffectiveModeNotLooser("Kimi", "kimiAgent", "default", null).status).toBe("unverified");
  });
});
