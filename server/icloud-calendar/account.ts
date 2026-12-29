// iCloud Calendar by Apple ID, for a computer without the Mac helper (Windows, Linux, a server). It answers the same
// calendar requests as the helper (apple-data.ts), so a bot's Apple Calendar tools work the same in both places.
import { AppleDataError, type AppleDataClient, type AppleReply } from "../apple-data.ts";
import { CalDavError, createCalDavClient, type CalDavClient, type CalDavDeps, type ICloudCalendar as CalendarEntry } from "./caldav.ts";
import type { ICalChanges, ICalEvent, ICalTime, ICalWrite } from "./ical.ts";
import { ICloudSignInStore, type ICloudSignIn } from "./store.ts";

const DAY_MS = 86_400_000;
/** An Apple ID is an email address or a phone number. */
const APPLE_ID = /^(?:[^\s@<>()",;:]{1,200}@[a-z0-9-]+(?:\.[a-z0-9-]+)+|\+?[0-9][0-9 ()-]{5,24})$/iu;
const SIGN_IN_HELP = "iCloud did not accept this Apple ID and password. It needs an app-specific password, made at account.apple.com under Sign-In and Security, not your Apple ID's own password.";
const SIGN_IN_PROBLEM = "iCloud stopped accepting the saved app-specific password. Ask the person to sign in again in Settings → Accounts.";

export interface ICloudCalendar extends AppleDataClient {
  signedIn(): boolean;
  /** iCloud refused the saved password. */
  problem(): boolean;
  /** Keeps the sign-in once iCloud accepts it; resolves to why not. */
  signIn(appleId: string, password: string): Promise<string | null>;
  signOut(): void;
}

/** When a time is, in ms since 1970: a local time in its zone is moved to UTC; a date or an unknown zone reads as UTC. */
export function instantOf(time: ICalTime): number {
  if ("date" in time) return Date.parse(`${time.date}T00:00:00Z`);
  const asUtc = Date.parse(time.dateTime.endsWith("Z") ? time.dateTime : `${time.dateTime}Z`);
  if (time.dateTime.endsWith("Z") || !time.timeZone) return asUtc;
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: time.timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    const offsetAt = (instant: number) => {
      const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
      return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!) - instant;
    };
    // Near a clock change the zone has two offsets: take the earliest instant that reads back as this local time, and for a
    // skipped hour the offset from before the change.
    const offsets = [asUtc - DAY_MS, asUtc, asUtc + DAY_MS].map(offsetAt);
    const fits = offsets.map((offset) => asUtc - offset).filter((instant) => offsetAt(instant) === asUtc - instant);
    return fits.length ? Math.min(...fits) : asUtc - Math.min(...offsets);
  } catch {
    return asUtc;
  }
}

const shown = (time: ICalTime) => ("date" in time ? time.date : new Date(instantOf(time)).toISOString());

const eventRow = (calendar: CalendarEntry, event: ICalEvent) => ({
  id: `${calendar.id}#${event.uid}`,
  title: event.title,
  start: shown(event.start),
  end: event.end && shown(event.end),
  duration: event.duration,
  allDay: "date" in event.start,
  repeats: event.repeats,
  replaces: event.replaces && shown(event.replaces),
  skips: event.skips?.map(shown),
  adds: event.adds?.map(shown),
  calendar: calendar.name,
  location: event.location?.slice(0, 500),
  notes: event.description?.slice(0, 2_000),
  status: event.status,
});

/** A date for an all-day event, else an instant in whole seconds, as the event is written. */
function writeTime(value: unknown): ICalWrite {
  const text = String(value);
  const time = Date.parse(text);
  if (Number.isNaN(time)) throw new AppleDataError("bad-event-times");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) return { instant: new Date(Math.floor(time / 1000) * 1000) };
  if (new Date(time).toISOString().slice(0, 10) !== text) throw new AppleDataError("bad-event-times");
  return { date: text };
}

function eventTimes(start: unknown, end: unknown): { start: ICalWrite; end: ICalWrite } {
  const from = writeTime(start);
  const at = (time: ICalWrite) => ("date" in time ? Date.parse(time.date) : time.instant.getTime());
  const to = end !== undefined ? writeTime(end)
    : "date" in from ? { date: new Date(at(from) + DAY_MS).toISOString().slice(0, 10) } : { instant: new Date(at(from) + 3_600_000) };
  if ("date" in from !== "date" in to) throw new AppleDataError("bad-event-times");
  if (at(to) <= at(from)) throw new AppleDataError("bad-event-window");
  return { start: from, end: to };
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export function createICloudCalendar(options: { dataDir: string; caldav?: CalDavDeps }): ICloudCalendar {
  const store = new ICloudSignInStore(options.dataDir);
  let home: { account: ICloudSignIn; url: URL } | null = null;
  /** Bumped by every sign-in and sign-out, so an older sign-in that finishes later saves nothing. */
  let generation = 0;

  async function asAccount<T>(run: (client: CalDavClient, home: URL) => Promise<T>): Promise<T> {
    const account = store.get();
    if (!account) throw new AppleDataError("signed-out", "iCloud Calendar is not signed in. Ask the person to sign in under Apple in Settings → Accounts.");
    const client = createCalDavClient(account, options.caldav);
    try {
      if (home?.account !== account) home = { account, url: await client.homeOf() };
      const result = await run(client, home.url);
      store.markProblem(account, false);
      return result;
    } catch (error) {
      if (!(error instanceof CalDavError)) throw error;
      if (error.code !== "signin") throw new AppleDataError(error.code, error.message);
      home = null;
      store.markProblem(account, true);
      throw new AppleDataError("signin", SIGN_IN_PROBLEM);
    }
  }

  const pick = (calendars: CalendarEntry[], wanted: string) => {
    const matches = calendars.filter((calendar) => calendar.id === wanted || calendar.name.toLowerCase() === wanted.toLowerCase());
    if (!matches.length) throw new AppleDataError("no-such-calendar");
    return matches;
  };

  const operations: Record<string, (args: Record<string, unknown>) => Promise<AppleReply>> = {
    request: async () => ({ granted: store.get() !== null }),
    calendars: async () => ({ calendars: (await asAccount((client, url) => client.listCalendars(url))).map(({ id, name, description }) => ({ id, name, description, account: "iCloud" })) }),
    events: (args) => asAccount(async (client, url) => {
      const from = new Date(String(args.from)), to = new Date(String(args.to));
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new AppleDataError("bad-date");
      if (to <= from) throw new AppleDataError("bad-window");
      const all = await client.listCalendars(url);
      const wanted = text(args.calendar);
      const lists = await Promise.all((wanted ? pick(all, wanted) : all).map(async (calendar) =>
        (await client.listEvents(url, calendar.id, from, to)).map((event) => ({ at: instantOf(event.start), row: eventRow(calendar, event) }))));
      const found = lists.flat().sort((a, b) => a.at - b.at);
      const max = Number(args.max ?? 25);
      return { events: found.slice(0, max).map(({ row }) => row), truncated: found.length > max };
    }),
    eventCreate: (args) => asAccount(async (client, url) => {
      const times = eventTimes(args.start, args.end);
      const all = await client.listCalendars(url);
      const wanted = text(args.calendar);
      const matches = wanted ? pick(all, wanted) : all;
      if (matches.length !== 1) throw new AppleDataError(wanted ? "ambiguous-calendar" : "which-calendar");
      const calendar = matches[0]!;
      const event = await client.createEvent(url, calendar.id, { title: String(args.title), ...times, location: text(args.location), notes: text(args.notes) }, new Date());
      return { event: eventRow(calendar, event) };
    }),
    eventUpdate: (args) => asAccount(async (client, url) => {
      const split = String(args.event).indexOf("#");
      const calendar = (await client.listCalendars(url)).find(({ id }) => id === String(args.event).slice(0, split));
      if (split < 1 || !calendar) throw new AppleDataError("no-such-event");
      const changes: ICalChanges = {
        title: text(args.title), location: text(args.location), notes: text(args.notes),
        ...(args.start === undefined ? {} : eventTimes(args.start, args.end)),
      };
      return { event: eventRow(calendar, await client.updateEvent(url, calendar.id, String(args.event).slice(split + 1), changes, new Date(), undefined, args.scope === "all")) };
    }),
  };

  return {
    call: (op, args = {}) => operations[op]?.(args) ?? Promise.reject(new AppleDataError("mac-only")),
    dispose() {},
    signedIn: () => store.get() !== null,
    problem: () => store.get()?.problem === true,
    async signIn(rawId, rawPassword) {
      const appleId = rawId.trim(), password = rawPassword.trim();
      if (!APPLE_ID.test(appleId)) return "Enter your Apple ID: the email address or phone number you sign in to iCloud with.";
      if (!password) return "Enter an app-specific password for this Apple ID.";
      const mine = ++generation;
      const client = createCalDavClient({ appleId, password }, options.caldav);
      let url: URL;
      try {
        url = await client.homeOf();
        await client.listCalendars(url);
      } catch (error) {
        if (!(error instanceof CalDavError)) throw error;
        return error.code === "signin" ? SIGN_IN_HELP : error.message;
      }
      if (mine !== generation) return "The iCloud sign-in changed elsewhere while this one was being checked. Look at it and try again if needed.";
      store.put({ appleId, password });
      home = { account: store.get()!, url };
      return null;
    },
    signOut() {
      generation += 1;
      home = null;
      store.remove();
    },
  };
}
