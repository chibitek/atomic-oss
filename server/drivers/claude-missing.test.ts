import { describe, expect, it } from "vitest";
import { claudeMissingReason } from "./claude-missing.ts";

describe("claudeMissingReason", () => {
  const missing = { ok: false, stdout: "", stderr: "", exitCode: null, timedOut: false, launchError: "ENOENT", ms: 3 };

  it("says the Claude app is there but Claude Code is not, and where Atomic looked", () => {
    const reason = claudeMissingReason("claude", missing, { searched: ["/Users/k/.local/bin", "/opt/homebrew/bin"], desktopApp: true });
    expect(reason).toContain("The Claude app is installed, but Claude Code");
    expect(reason).toContain("same Claude plan");
    expect(reason).toContain("  /opt/homebrew/bin");
  });

  it("names a check that timed out instead of calling it missing", () => {
    const reason = claudeMissingReason("claude", { ...missing, launchError: undefined, timedOut: true, ms: 15_000 }, { searched: [], desktopApp: false });
    expect(reason).toContain("did not answer within 15 seconds");
    expect(reason).not.toContain("was not found");
  });
});
