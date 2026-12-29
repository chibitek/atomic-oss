// The Apple account on this Mac: a company bot is refused Apple data by the
// same rules index.ts applies (effectiveBotAccountIds + connectionsFor), and
// the Private Bot reads real Calendar, Reminders and Contacts through the
// built helper (pnpm build:apple-data). The read tests run only on a Mac
// with the helper built and macOS permission already given.
import { afterAll, describe, expect, it } from "vitest";

import { effectiveBotAccountIds } from "../shared/oauth-account-grants.ts";
import { APPLE_ACCOUNT_ID, APPLE_FAMILIES, accountProvider, isAccountToolFamily } from "../shared/oauth-providers.ts";
import {
  APPLE_ACCOUNT_LABEL,
  appleAccountRecord,
  appleAllowedAccount,
  appleConnectedAccount,
  appleErrorMessage,
  createAppleDataClient,
  resolveAppleDataHelper,
  withAppleFamily,
} from "./apple-data.ts";
import { accountsInternalResponse, type AccountsManager } from "./oauth-account-internal.ts";
import { accountToolList, isReadOnlyAccountTool } from "./oauth-account-tools.ts";
import { connectionsFor, personalConfig, withPersonalConnection } from "./personal-bot.ts";

const record = { addedAt: 1_700_000_000_000, families: [...APPLE_FAMILIES] };
const accounts: AccountsManager = {
  account: (id) => (id === APPLE_ACCOUNT_ID ? appleAllowedAccount(record) : null),
  accessToken: async () => { throw new Error("Apple has no token"); },
  invalidate: () => {},
};
const personal = [APPLE_ACCOUNT_ID];

/** What index.ts's accountScopedBot hands the internal route. */
function scoped<T extends { accounts?: string[]; personal?: unknown }>(bot: T, policy: "opt-in" | "all-company-bots" = "opt-in"): T {
  const requested = effectiveBotAccountIds({ bot, policy, connectedIds: [APPLE_ACCOUNT_ID], personalIds: personal });
  return { ...bot, accounts: connectionsFor(bot, requested, personal) };
}

const helper = resolveAppleDataHelper();
const apple = createAppleDataClient({ command: helper });
afterAll(() => apple.dispose());

const call = (bot: { accounts?: string[]; personal?: unknown }, name: string, args: Record<string, unknown> = {}) =>
  accountsInternalResponse({ method: "POST", path: "/api/internal/accounts/call", body: { name, arguments: args }, bot: scoped(bot), accounts, apple });

describe("the Apple account record", () => {
  it("parses only a well-formed record and keeps known families once", () => {
    expect(appleAccountRecord(undefined)).toBeNull();
    expect(appleAccountRecord({})).toBeNull();
    expect(appleAccountRecord({ addedAt: 5, families: ["appleCalendar", "appleCalendar", "gmail"] })).toEqual({ addedAt: 5, families: ["appleCalendar"] });
    expect(withAppleFamily(null, "appleContacts", 9)).toEqual({ addedAt: 9, families: ["appleContacts"] });
    expect(appleConnectedAccount({ addedAt: 9, families: ["appleContacts"] }).missing).toEqual(["appleCalendar", "appleCalendarWrite", "appleReminders", "appleRemindersWrite", "icloudDrive"]);
  });

  it("turns on reading with changes, and never changes with reading", () => {
    expect(withAppleFamily(null, "appleCalendar", 9).families).toEqual(["appleCalendar"]);
    expect(withAppleFamily(null, "appleCalendarWrite", 9).families).toEqual(["appleCalendar", "appleCalendarWrite"]);
    expect(withAppleFamily(null, "appleRemindersWrite", 9).families).toEqual(["appleReminders", "appleRemindersWrite"]);
  });

  it("lives in the Personal settings and survives other Personal changes", () => {
    const saved = personalConfig({ appleAccount: record, connections: { accounts: [APPLE_ACCOUNT_ID] } });
    expect(saved.appleAccount).toEqual(record);
    expect(withPersonalConnection(saved, "accounts", APPLE_ACCOUNT_ID, false)).toMatchObject({ appleAccount: record, connections: { accounts: [] } });
    expect(personalConfig({ appleAccount: {} }).appleAccount).toBeUndefined();
  });

  it("is an Apple id, Apple families, and tools that only read except the calendar and reminder ones that add or change", () => {
    expect(accountProvider(APPLE_ACCOUNT_ID)).toBeNull();
    for (const family of APPLE_FAMILIES) expect(isAccountToolFamily("apple", family)).toBe(true);
    expect(isAccountToolFamily("apple", "gmail")).toBe(false);
    const tools = accountToolList(["apple"]).map((tool) => tool.name);
    expect(tools).toEqual(["list_accounts", "apple_calendar_list_calendars", "apple_calendar_create_event", "apple_calendar_update_event", "apple_calendar_list_events", "apple_reminders_list", "apple_reminders_create", "apple_contacts_search", "icloud_drive_list", "icloud_drive_read"]);
    expect(tools.filter((name) => !isReadOnlyAccountTool(name))).toEqual(["apple_calendar_create_event", "apple_calendar_update_event", "apple_reminders_create"]);
  });
});

describe("a company bot", () => {
  it("is refused Apple data even when it lists the account itself", async () => {
    for (const policy of ["opt-in", "all-company-bots"] as const) {
      expect(scoped({ accounts: [APPLE_ACCOUNT_ID] }, policy).accounts).toEqual([]);
      expect(scoped({} as { accounts?: string[] }, policy).accounts).toEqual([]);
    }
    const response = await call({ accounts: [APPLE_ACCOUNT_ID] }, "apple_calendar_list_events", { timeMin: "2026-11-01T00:00:00Z", timeMax: "2026-11-02T00:00:00Z" });
    expect(response).toMatchObject({ status: 403 });
    const tools = await accountsInternalResponse({ method: "GET", path: "/api/internal/accounts/tools", bot: scoped({ accounts: [APPLE_ACCOUNT_ID] }), accounts });
    expect((tools!.body.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual(["list_accounts"]);
    const listed = await call({ accounts: [APPLE_ACCOUNT_ID] }, "list_accounts");
    expect(String(listed!.body.text)).not.toContain(APPLE_ACCOUNT_LABEL);
  });
});

describe("the Private Bot", () => {
  const privateBot = { personal: true, accounts: [APPLE_ACCOUNT_ID] };

  it("gets the Apple tools and sees the account labelled personal", async () => {
    expect(scoped(privateBot).accounts).toEqual([APPLE_ACCOUNT_ID]);
    const listed = JSON.parse(String((await call(privateBot, "list_accounts"))!.body.text));
    expect(listed.accounts).toEqual([{ id: APPLE_ACCOUNT_ID, email: APPLE_ACCOUNT_LABEL, provider: "Apple", status: "signed in", missing: [], sensitivity: "personal" }]);
  });

  it("is told plainly when a family is not turned on", async () => {
    const onlyCalendar: AccountsManager = { ...accounts, account: (id) => (id === APPLE_ACCOUNT_ID ? appleAllowedAccount({ ...record, families: ["appleCalendar"] }) : null) };
    const response = await accountsInternalResponse({ method: "POST", path: "/api/internal/accounts/call", body: { name: "apple_contacts_search", arguments: { q: "a" } }, bot: scoped(privateBot), accounts: onlyCalendar, apple });
    expect(response!.body).toMatchObject({ isError: true, text: expect.stringContaining("Apple Contacts is not turned on") });
  });

  it("cannot step outside iCloud Drive", async () => {
    const response = await call(privateBot, "icloud_drive_list", { path: "../.." });
    expect(response!.body).toMatchObject({ isError: true });
  });

  describe.runIf(helper !== null)("reading real data on this Mac", () => {
    // The helper being built is not enough: macOS must also have allowed this
    // process. Without that grant the read is skipped, not failed.
    const read = async (skip: (note: string) => never, name: string, args: Record<string, unknown>) => {
      const response = await call(privateBot, name, args);
      if (response!.body.text === appleErrorMessage("not-authorized")) skip("macOS has not allowed this process to read Apple data");
      expect(response!.status).toBe(200);
      expect(response!.body.isError, String(response!.body.text)).toBe(false);
      const body = JSON.parse(String(response!.body.text));
      expect(body).toMatchObject({ account: APPLE_ACCOUNT_LABEL, sensitivity: "personal" });
      return body;
    };

    it("reads Calendar events", async ({ skip }) => {
      const now = Date.now();
      const body = await read(skip, "apple_calendar_list_events", { timeMin: new Date(now - 7 * 86_400_000).toISOString(), timeMax: new Date(now + 7 * 86_400_000).toISOString(), max: 5 });
      expect(Array.isArray(body.events)).toBe(true);
    });

    it("reads Reminders", async ({ skip }) => {
      const body = await read(skip, "apple_reminders_list", { max: 5 });
      expect(Array.isArray(body.reminders)).toBe(true);
      expect(Array.isArray(body.lists)).toBe(true);
    });

    it("searches Contacts", async ({ skip }) => {
      const body = await read(skip, "apple_contacts_search", { q: "a", max: 3 });
      expect(Array.isArray(body.contacts)).toBe(true);
    });
  });
});
