import { describe, expect, it } from "vitest";

import { cliPathState, defaultCliValue } from "./EnginesSettings";
import { initialState, reducer as appReducer } from "@/state/store";

describe("CLI path auto-fill", () => {
  it("shows the detected binary as the default value for any engine", () => {
    for (const [cliDefault, found] of [["claude", "/Users/e/.local/bin/claude"], ["codex", "/opt/homebrew/bin/codex"], ["agy", "/Applications/Antigravity.app/Contents/Resources/app/bin/agy"]] as const) {
      const engine = { cliDefault, cliCandidates: [found, `/usr/local/bin/${cliDefault}`] };
      expect(cliPathState(engine)).toEqual({ kind: "detected", path: found, others: [`/usr/local/bin/${cliDefault}`] });
      expect(defaultCliValue(engine)).toBe(found);
    }
  });

  it("keeps a person's own path over the detected one", () => {
    const engine = { cli: "/opt/tools/kimi-wrapper", cliDefault: "kimi", cliCandidates: ["/Users/e/.kimi-code/bin/kimi"] };
    expect(cliPathState(engine)).toEqual({ kind: "override", path: "/opt/tools/kimi-wrapper" });
    expect(defaultCliValue(engine)).toBe("/opt/tools/kimi-wrapper");
  });

  it("says what it looked for when nothing is found, and has no row for a key-only engine", () => {
    expect(cliPathState({ cliDefault: "grok", cliCandidates: [] })).toEqual({ kind: "missing", name: "grok" });
    expect(defaultCliValue({ cliDefault: "grok", cliCandidates: [] })).toBe("");
    expect(cliPathState({})).toEqual({ kind: "none" });
  });
});

describe("Settings navigation with a focus target", () => {
  it("opens the right tab and records which row to focus", () => {
    const next = appReducer(initialState, { type: "toggleAppSettings", open: true, section: "connections", focus: "key:mistral" });
    expect(next.appSettingsOpen).toBe(true);
    expect(next.appSettingsSection).toBe("connections");
    expect(next.appSettingsFocus?.target).toBe("key:mistral");
    // asking again for the same row still fires (a new nonce), so the button never does nothing
    const again = appReducer(next, { type: "toggleAppSettings", open: true, section: "connections", focus: "key:mistral" });
    expect(again.appSettingsFocus!.nonce).toBeGreaterThan(next.appSettingsFocus!.nonce);
  });
});
