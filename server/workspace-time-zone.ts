// The workspace's time zone: the zone "the month" of the spend cap and the
// "9:00" of a daily or weekday routine are read in. Settings saves it as
// config.json `timeZone` (an IANA name such as "America/New_York"); empty or
// absent, or a name this computer's Intl does not know, means this computer's
// own zone. Cron routines keep the zone saved on each routine.
//
// Read from config.json once, then kept current from every saveConfig, so a
// caller on a hot path (each turn, each scheduler tick) never reads the disk.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { hostTimeZone, isTimeZone } from "../shared/zoned-time.ts";
import { DATA_DIR, onConfigSaved } from "./config.ts";

let saved: { value: unknown } | null = null;

onConfigSaved((_before, after) => {
  saved = { value: after.timeZone };
});

function readSaved(): unknown {
  if (saved) return saved.value;
  let value: unknown;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(DATA_DIR, "config.json"), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = (parsed as Record<string, unknown>).timeZone;
  } catch {
    // no config yet, or one loadConfig will report: this computer's zone
  }
  saved = { value };
  return value;
}

/** The zone Settings saved, or "" when it follows this computer. */
export function savedWorkspaceTimeZone(): string {
  const value = readSaved();
  return isTimeZone(value) ? value : "";
}

/** The zone to read wall-clock times in: the saved one, else this computer's. */
export function workspaceTimeZone(): string {
  return savedWorkspaceTimeZone() || hostTimeZone();
}

/** Settings' view: what is saved, what is used, and the computer's own zone. */
export function workspaceTimeZoneStatus(): { saved: string; effective: string; host: string } {
  return { saved: savedWorkspaceTimeZone(), effective: workspaceTimeZone(), host: hostTimeZone() };
}

export function resetWorkspaceTimeZoneForTests(): void {
  saved = null;
}
