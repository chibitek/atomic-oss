// iCloud Calendar by Apple ID through the tools a bot uses, against a CalDAV server on this computer that answers as
// iCloud does. Nothing here reaches Apple.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { APPLE_ACCOUNT_ID } from "../../shared/oauth-providers.ts";
import { createAppleAccount } from "../apple-data.ts";
import type { AppleAccountRecord } from "../apple-data.ts";
import { runAccountTool } from "../oauth-account-tools.ts";
import { createICloudCalendar, instantOf } from "./account.ts";
import { close, fakeServer, LOGIN, local, storing } from "./testing/fake-caldav.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "atomic-icloud-"));
  let refuse = false;
  const fake = storing(() => origin);
  const { server, origin, seen } = await fakeServer((request) => (refuse ? { status: 401, body: "" } : fake.answer(request)));
  cleanups.push(() => close(server), () => rmSync(dir, { recursive: true, force: true }));
  let personal: { appleAccount?: AppleAccountRecord } = {};
  const oauth = { account: () => null, accessToken: async () => "", invalidate: () => {} };
  const open = () => createAppleAccount({
    oauth, helper: null, personal: () => personal, savePersonal: (value: unknown) => { personal = value as typeof personal; },
    icloud: createICloudCalendar({ dataDir: dir, caldav: local(origin) }),
  } as unknown as Parameters<typeof createAppleAccount>[0]);
  const apple = open();
  const run = (name: string, args: Record<string, unknown>, from = apple) => {
    const account = from.accounts.account(APPLE_ACCOUNT_ID);
    return runAccountTool({ allowed: account ? [account] : [], apple: from.client, accessToken: async () => "", invalidate: () => {} }, name, args);
  };
  return { dir, apple, open, run, seen, stored: fake.stored, refuse: () => { refuse = true; } };
}

const HOME = "/1234/calendars/home/";

describe("iCloud Calendar by Apple ID", () => {
  it("keeps only a sign-in iCloud accepts, turns on reading alone, and stores nothing readable", async () => {
    const { apple, dir, open } = await setup();
    expect(apple.status()).toMatchObject({ configured: true, signIn: "apple-id", accounts: [] });
    expect(await apple.routes!.signIn!(LOGIN.appleId, "wrong")).toContain("app-specific password");
    expect(await apple.routes!.signIn!("not an id", LOGIN.password)).toContain("Enter your Apple ID");
    expect(apple.status().accounts).toEqual([]);

    expect(await apple.routes!.signIn!(LOGIN.appleId, LOGIN.password)).toBeNull();
    expect(apple.status().accounts[0]).toMatchObject({ email: "iCloud Calendar", status: "ok", families: ["appleCalendar", "appleCalendarWrite"], missing: ["appleCalendarWrite"] });
    const folder = join(dir, "providers", "icloud-calendar");
    for (const file of readdirSync(folder)) {
      expect(readFileSync(join(folder, file), "utf8")).not.toMatch(new RegExp(`${LOGIN.password}|${LOGIN.appleId}`, "u"));
      if (process.platform !== "win32") expect(statSync(join(folder, file)).mode & 0o077).toBe(0);
    }
    expect(open().status().accounts).toHaveLength(1);
  });

  it("offers calendars only, and refuses to write until that is turned on", async () => {
    const { apple, run, seen } = await setup();
    await apple.routes!.signIn!(LOGIN.appleId, LOGIN.password);
    expect(await apple.routes!.turnOn("appleReminders")).toContain("only available on a Mac");
    expect((await run("apple_reminders_list", {})).isError).toBe(true);
    expect(await run("apple_calendar_create_event", { title: "Dentist", start: "2026-12-28", calendar: "Home" })).toMatchObject({ isError: true, text: expect.stringContaining("not turned on") });
    expect(seen.some((one) => one.method === "PUT")).toBe(false);
  });

  it("adds, lists and changes an event with the tools the Mac uses", async () => {
    const { apple, run, stored } = await setup();
    await apple.routes!.signIn!(LOGIN.appleId, LOGIN.password);
    expect(await apple.routes!.turnOn("appleCalendarWrite")).toBeNull();
    expect(JSON.parse((await run("apple_calendar_list_calendars", {})).text).calendars.map((one: { name: string }) => one.name)).toEqual(["Home", "Work & side"]);
    expect((await run("apple_calendar_create_event", { title: "x", start: "2026-12-28" })).text).toContain("Say which calendar");

    const added = JSON.parse((await run("apple_calendar_create_event", { title: "Dentist", start: "2026-12-28T09:00:00-05:00", calendar: "home" })).text).event;
    expect(added).toMatchObject({ title: "Dentist", start: "2026-12-28T14:00:00.000Z", end: "2026-12-28T15:00:00.000Z", allDay: false, calendar: "Home" });

    const changed = await run("apple_calendar_update_event", { eventId: added.id, title: "Dentist, moved", start: "2026-12-29", end: "2026-12-30" });
    expect(changed.isError, changed.text).toBe(false);
    expect(JSON.parse(changed.text).event).toMatchObject({ id: added.id, title: "Dentist, moved", start: "2026-12-29", allDay: true });
    expect(stored.size).toBe(1);
  });

  it("asks before changing a whole series, and leaves an event with guests alone", async () => {
    const { apple, run, stored } = await setup();
    await apple.routes!.signIn!(LOGIN.appleId, LOGIN.password);
    await apple.routes!.turnOn("appleCalendarWrite");
    const put = (uid: string, line: string) => stored.set(`${HOME}${uid}.ics`, { etag: `"${uid}"`, text: ["BEGIN:VCALENDAR", "BEGIN:VEVENT", `UID:${uid}`, "DTSTART:20261228T140000Z", line, "SUMMARY:Gym", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n") });
    put("weekly", "RRULE:FREQ=WEEKLY");
    put("meeting", "ATTENDEE:mailto:b@example.com");
    const change = (uid: string, extra = {}) => run("apple_calendar_update_event", { eventId: `${HOME}#${uid}`, title: "Swim", ...extra });
    expect(await change("weekly")).toMatchObject({ isError: true, text: expect.stringContaining("whole series") });
    expect((await change("weekly", { scope: "all" })).isError).toBe(false);
    expect(await change("meeting")).toMatchObject({ isError: true, text: expect.stringContaining("invitees") });
    expect(stored.get(`${HOME}meeting.ics`)!.text).toContain("SUMMARY:Gym");
  });

  it("asks for a new sign-in when iCloud stops accepting the password, and forgets it on removal", async () => {
    const { apple, run, refuse, dir } = await setup();
    await apple.routes!.signIn!(LOGIN.appleId, LOGIN.password);
    refuse();
    expect((await run("apple_calendar_list_calendars", {})).isError).toBe(true);
    expect(apple.status().accounts[0]!.status).toBe("reauth");
    expect(apple.routes!.remove()).toBe(true);
    expect(apple.status().accounts).toEqual([]);
    expect(readdirSync(join(dir, "providers", "icloud-calendar"))).not.toContain("account.enc");
  });
});

describe("instantOf", () => {
  it("reads a local time in its own zone, across a clock change", () => {
    expect(new Date(instantOf({ dateTime: "2026-07-01T09:00:00", timeZone: "America/New_York" })).toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(new Date(instantOf({ dateTime: "2026-11-01T01:30:00", timeZone: "America/New_York" })).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(new Date(instantOf({ dateTime: "2026-07-01T09:00:00", timeZone: "Nowhere/Else" })).toISOString()).toBe("2026-07-01T09:00:00.000Z");
  });
});
