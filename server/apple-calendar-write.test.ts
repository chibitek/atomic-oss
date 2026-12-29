// Changing Apple Calendar events through a stand-in helper: what reaches the helper, what is refused before it, and
// that reading alone never lets a bot write. No test touches a real calendar.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { APPLE_ACCOUNT_ID } from "../shared/oauth-providers.ts";
import { appleAllowedAccount, createAppleDataClient, type AppleDataClient, type AppleFamily } from "./apple-data.ts";
import { runAccountTool } from "./oauth-account-tools.ts";

const HELPER = `
const { appendFileSync } = require("node:fs");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  appendFileSync(process.argv[2], line + "\\n");
  const request = JSON.parse(line);
  if (request.title === "hang") return;
  const reply = request.event === "guests" ? { error: "has-guests" } : { event: { id: "saved" } };
  process.stdout.write(JSON.stringify({ id: request.id, ...reply }) + "\\n");
});`;

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function setup(families: AppleFamily[] = ["appleCalendar", "appleCalendarWrite"], requestTimeoutMs = 20_000) {
  const dir = mkdtempSync(join(tmpdir(), "atomic-apple-write-"));
  const script = join(dir, "helper.cjs"), log = join(dir, "log");
  writeFileSync(script, HELPER);
  writeFileSync(log, "");
  const apple: AppleDataClient = createAppleDataClient({ command: process.execPath, args: [script, log], requestTimeoutMs });
  cleanups.push(() => { apple.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const run = (name: string, args: Record<string, unknown>) => runAccountTool({
    allowed: [appleAllowedAccount({ addedAt: 1, families })], apple,
    accessToken: async () => { throw new Error("Apple has no token"); }, invalidate: () => {},
  }, name, args);
  const sent = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { run, sent };
}

it("adds an event and labels the answer personal", async () => {
  const { run, sent } = setup();
  const outcome = await run("apple_calendar_create_event", { account: APPLE_ACCOUNT_ID, title: "Dentist", start: "2026-12-28T09:00:00-05:00", calendar: "Family" });
  expect(outcome.isError, outcome.text).toBe(false);
  expect(JSON.parse(outcome.text)).toMatchObject({ sensitivity: "personal", event: { id: "saved" } });
  expect(sent()).toEqual([{ id: "a1", op: "eventCreate", title: "Dentist", start: "2026-12-28T09:00:00-05:00", calendar: "Family" }]);
});

it("changes one repeat of an event, sending only the fields given", async () => {
  const { run, sent } = setup();
  expect((await run("apple_calendar_update_event", { eventId: "e1", occurrence: "2026-12-28T14:00:00Z", scope: "one", notes: "" })).isError).toBe(false);
  expect(sent()).toEqual([{ id: "a1", op: "eventUpdate", event: "e1", occurrence: "2026-12-28T14:00:00Z", scope: "one", notes: "" }]);
});

it("refuses to write when only reading is turned on", async () => {
  const { run, sent } = setup(["appleCalendar"]);
  const outcome = await run("apple_calendar_create_event", { title: "Dentist", start: "2026-12-28" });
  expect(outcome).toMatchObject({ isError: true, text: expect.stringContaining("Add and change Apple Calendar events is not turned on") });
  expect(sent()).toEqual([]);
});

it("refuses an unclear change before it reaches Calendar", async () => {
  const { run, sent } = setup();
  for (const args of [{ eventId: "e1" }, { eventId: "e1", start: "2026-12-28" }, { eventId: "e1", title: "two\nlines" }]) {
    expect((await run("apple_calendar_update_event", args)).isError).toBe(true);
  }
  expect((await run("apple_calendar_create_event", { title: "No zone", start: "2026-12-28T09:00:00" })).isError).toBe(true);
  expect(sent()).toEqual([]);
});

it("says why an event with guests was left alone", async () => {
  const { run } = setup();
  expect(await run("apple_calendar_update_event", { eventId: "guests", title: "New" })).toMatchObject({ isError: true, text: expect.stringContaining("has guests") });
});

it("warns that a save with no answer may still have happened", async () => {
  const { run } = setup(undefined, 500);
  expect(await run("apple_calendar_create_event", { title: "hang", start: "2026-12-28" })).toMatchObject({ isError: true, text: expect.stringContaining("may have been saved") });
});
