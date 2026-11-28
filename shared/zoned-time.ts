// Wall-clock arithmetic in a named time zone, on Intl alone: what the clock
// on the wall reads at an instant, and the instant a wall-clock reading
// names. Used where "the month" or "9:00" must mean the person's zone and
// not the host's or UTC (server/spend.ts, server/routine-daily-schedule.ts).

export interface WallClock {
  year: number;
  /** 1 to 12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formats.set(timeZone, format);
  }
  return format;
}

/** True for a zone name Intl accepts. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    formatFor(value);
    return true;
  } catch {
    return false;
  }
}

/** The zone this computer is set to; UTC when the host names none Intl can use (an empty TZ). */
export function hostTimeZone(): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isTimeZone(zone) ? zone : "UTC";
}

export function wallClock(at: number, timeZone: string): WallClock {
  const fields: Record<string, number> = {};
  for (const part of formatFor(timeZone).formatToParts(at)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return { year: fields.year!, month: fields.month!, day: fields.day!, hour: fields.hour!, minute: fields.minute!, second: fields.second! };
}

const asUtc = (wall: WallClock): number => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);

/** The instant the zone's clocks read `wall` (fields may overflow, as in
 * Date.UTC: day 32 is the next month). A reading that happens twice, when
 * clocks go back, names its first instant; one that never happens, when
 * clocks go forward, names the instant that much past the jump. */
export function zonedInstant(wall: WallClock, timeZone: string): number {
  const target = asUtc(wall);
  const offsetAt = (at: number) => asUtc(wallClock(at, timeZone)) - at;
  const first = target - offsetAt(target);
  const second = target - offsetAt(first);
  const hits = [first, second].filter((at) => asUtc(wallClock(at, timeZone)) === target);
  return hits.length ? Math.min(...hits) : Math.max(first, second);
}

/** 0 (Sunday) to 6, for a calendar date. */
export function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}
