// When a daily or weekday routine next fires. The time is a wall-clock
// reading in a time zone (the workspace's when the caller has one, else this
// computer's), found field by field so "9:00" stays 9:00 across a clock
// change and does not depend on the zone the host process runs in.
import { wallClock, weekdayOf, zonedInstant } from "../shared/zoned-time.ts";
import { workspaceTimeZone } from "./workspace-time-zone.ts";

/** Next instant strictly after `after` that reads `time` (HH:MM) on one of
 * `weekdays` (Sunday = 0) in `timeZone`. */
export function nextDailyOccurrence(time: string, weekdays: readonly number[], after: number, timeZone: string = workspaceTimeZone()): number | null {
  const [hour, minute] = time.split(":").map(Number);
  const allowed = new Set(weekdays);
  const today = wallClock(after, timeZone);
  for (let offset = 0; offset <= 8; offset++) {
    const day = today.day + offset;
    const at = zonedInstant({ year: today.year, month: today.month, day, hour: hour!, minute: minute!, second: 0 }, timeZone);
    if (at > after && allowed.has(weekdayOf(today.year, today.month, day))) return at;
  }
  return null;
}
