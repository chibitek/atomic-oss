import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("per-bot desktop create fix (regression)", () => {
  it("ComputerPanel allows per-bot creation when bot is set to vm regardless of pinned thread", () => {
    const content = readFileSync("src/components/ComputerPanel.tsx", "utf8");
    expect(content).toContain(`const canManageVm = profileBot.computer === "vm"`);
    expect(content).toContain(`profileVmStatus`);
    // Banner appears when the current conversation is pinned elsewhere but the bot needs a per-bot VM.
    expect(content).toContain(`profileBot.computer === "vm" && livePlace !== "vm"`);
    expect(content).not.toContain(`const canManageVm = profileBot.computer === "vm" && livePlace === "vm"`);
  });

  it("LocalComputerSection hides the shared podman run command while in per-bot mode", () => {
    const content = readFileSync("src/components/LocalComputerSection.tsx", "utf8");
    expect(content).toContain(`!perBot && c?.run`);
    expect(content).not.toMatch(/\{\s*c\?\.run\s*&&\s*<details[^]*Show command/);
  });
});
