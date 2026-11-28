import { afterEach, describe, expect, it } from "vitest";

import { noteText, sourceBadges } from "./McpImportDetected";
import { setLocale } from "@/lib/i18n";

afterEach(() => setLocale("en"));

describe("detected MCP server list", () => {
  it("shows one badge per tool, with project details in its tooltip", () => {
    expect(sourceBadges([
      { id: "claude-code", label: "Claude Code" },
      { id: "claude-code", label: "Claude Code", detail: "/work/app" },
      { id: "codex", label: "Codex" },
    ])).toEqual([
      { id: "claude-code", label: "Claude Code", details: ["/work/app"] },
      { id: "codex", label: "Codex", details: [] },
    ]);
  });

  it("words each import note, naming the keys that were not copied", () => {
    expect(noteText({ code: "envFromEnvironment", keys: ["GH_TOKEN", "Authorization"] })).toContain("GH_TOKEN, Authorization");
    expect(noteText({ code: "placeholder", keys: ["API_KEY"] })).toContain("API_KEY");
    expect(noteText({ code: "disabledInSource" })).toBe("Switched off in the tool it came from.");
  });
});
