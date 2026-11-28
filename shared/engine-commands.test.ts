import { describe, expect, it } from "vitest";

import { BUILT_IN_DRIVERS } from "../server/drivers/builtIn.ts";
import { looksLikeCommand } from "./engine-commands.ts";

describe("engine command boxes", () => {
  it("accepts real install and sign-in commands", () => {
    for (const command of [
      "npm install -g @openai/codex",
      "curl -fsSL https://x.ai/cli/install.sh | bash",
      "irm https://x.ai/cli/install.ps1 | iex",
      "iex (irm https://hermes-agent.nousresearch.com/install.ps1)",
      "codex login",
    ]) expect(looksLikeCommand(command), command).toBe(true);
  });

  it("refuses prose, blanks and multi-line text", () => {
    for (const text of [
      "Create an Ollama API key at https://ollama.com/settings/keys, then save it in Settings > Connections",
      "Turn on Apple Intelligence in System Settings.",
      "Save an Ollama API key in Settings \u2192 Connections",
      "",
      "  ",
      "npm install -g x\nrm -rf ~",
      " npm install -g x",
      undefined,
    ]) expect(looksLikeCommand(text), String(text)).toBe(false);
  });

  it("no built-in engine puts prose in a command field", () => {
    for (const driver of BUILT_IN_DRIVERS) {
      const install = driver.install;
      if (!install) continue;
      for (const [platform, command] of Object.entries(install.command ?? {})) {
        expect(looksLikeCommand(command), `${driver.driverKind} ${platform}: ${command}`).toBe(true);
      }
      if (install.signInCommand !== undefined) {
        expect(looksLikeCommand(install.signInCommand), `${driver.driverKind} sign-in: ${install.signInCommand}`).toBe(true);
      }
    }
  });

  it("key-only engines have a key field and no command at all", () => {
    const keyOnly = BUILT_IN_DRIVERS.filter((driver) => driver.install?.key);
    expect(keyOnly.map((driver) => driver.driverKind).sort()).toEqual(["mistral", "ollamaCloud", "openai-compat"]);
    for (const driver of keyOnly) {
      expect(driver.install?.command).toBeUndefined();
      expect(driver.install?.signInCommand).toBeUndefined();
      expect(driver.install?.key?.url).toMatch(/^https:\/\//);
    }
    expect(BUILT_IN_DRIVERS.find((driver) => driver.driverKind === "openai-compat")?.install?.key)
      .toEqual({ config: "openaiCompat", url: "https://ollama.com/settings/keys" });
  });
});
