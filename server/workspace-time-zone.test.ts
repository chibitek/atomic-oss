// The workspace time zone Settings saves is the zone the spend-cap month and
// daily routines read; empty or unknown falls back to this computer's zone.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hostTimeZone, wallClock } from "../shared/zoned-time.ts";
import { DATA_DIR, ensureDirs, parseConfigPatch, saveConfig } from "./config.ts";
import { nextDailyOccurrence } from "./routine-daily-schedule.ts";
import { resetWorkspaceTimeZoneForTests, savedWorkspaceTimeZone, workspaceTimeZone, workspaceTimeZoneStatus } from "./workspace-time-zone.ts";

const configPath = () => join(DATA_DIR, "config.json");
// A zone that is never this computer's, so the fallback is visible.
const OTHER = hostTimeZone() === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";

describe("workspace time zone", () => {
  beforeEach(() => { ensureDirs(); rmSync(configPath(), { force: true }); resetWorkspaceTimeZoneForTests(); });
  afterEach(() => { rmSync(configPath(), { force: true }); resetWorkspaceTimeZoneForTests(); });

  it("follows this computer when nothing is saved", () => {
    expect(savedWorkspaceTimeZone()).toBe("");
    expect(workspaceTimeZone()).toBe(hostTimeZone());
    expect(workspaceTimeZoneStatus()).toEqual({ saved: "", effective: hostTimeZone(), host: hostTimeZone() });
  });

  it("reads a zone saved before this process started", () => {
    writeFileSync(configPath(), JSON.stringify({ timeZone: OTHER }));
    expect(workspaceTimeZone()).toBe(OTHER);
  });

  it("picks up a save at once, and an empty save goes back to this computer", () => {
    expect(workspaceTimeZone()).toBe(hostTimeZone());
    saveConfig({ timeZone: OTHER });
    expect(workspaceTimeZoneStatus()).toMatchObject({ saved: OTHER, effective: OTHER });
    saveConfig({ timeZone: "" });
    expect(workspaceTimeZone()).toBe(hostTimeZone());
  });

  it("treats a stored name Intl does not know as unset, without breaking settings", () => {
    writeFileSync(configPath(), JSON.stringify({ timeZone: "Mars/Olympus_Mons" }));
    expect(savedWorkspaceTimeZone()).toBe("");
    expect(workspaceTimeZone()).toBe(hostTimeZone());
  });

  it("accepts real zones and empty in a settings patch, and refuses anything else", () => {
    expect(parseConfigPatch({ timeZone: OTHER }).timeZone).toBe(OTHER);
    expect(parseConfigPatch({ timeZone: "" }).timeZone).toBe("");
    expect(() => parseConfigPatch({ timeZone: "Mars/Olympus_Mons" })).toThrow(/time zone/);
    expect(() => parseConfigPatch({ timeZone: 5 })).toThrow();
  });

  it("daily routines fire at the saved zone's 9:00 when the caller names no zone", () => {
    saveConfig({ timeZone: OTHER });
    const next = nextDailyOccurrence("09:00", [0, 1, 2, 3, 4, 5, 6], Date.parse("2026-11-22T12:00:00.000Z"));
    expect(next).not.toBeNull();
    expect(wallClock(next!, OTHER)).toMatchObject({ hour: 9, minute: 0 });
  });
});
