// The atomic_accounts tools for the Apple account on this Mac. They run in
// oauth-account-tools.ts like the Google and Microsoft ones, but call the
// Apple data helper (apple-data.ts) instead of a web API: read only, and
// every result is labelled sensitivity: "personal".
import { z } from "zod";

import { APPLE_FAMILIES, type AccountToolFamily } from "../shared/oauth-providers.ts";
import { AppleDataError, type AppleFamily } from "./apple-data.ts";
export type { AppleAccount, AppleDataClient } from "./apple-data.ts";
import { missingFamilies } from "./oauth-accounts.ts";
import { providerLabel, type AllowedAccount, type McpToolAnnotations, type ToolContext, type ToolDefinition } from "./oauth-account-core.ts";
export { providerLabel };

const base = z.object({ account: z.string().max(320).optional() });
const instant = z.string().max(64);
const eventsArgs = base.extend({ timeMin: instant, timeMax: instant, calendar: z.string().min(1).max(320).optional(), max: z.number().int().min(1).max(100).optional() }).strict();
const remindersArgs = base.extend({ list: z.string().min(1).max(320).optional(), completed: z.boolean().optional(), max: z.number().int().min(1).max(200).optional() }).strict();
const contactsArgs = base.extend({ q: z.string().min(1).max(320), max: z.number().int().min(1).max(50).optional() }).strict();
const drivePath = z.string().max(1_024).refine((value) => !value.split("/").includes(".."), "path must stay inside iCloud Drive");
const listArgs = base.extend({ path: drivePath.optional() }).strict();
const readArgs = base.extend({ path: drivePath.min(1) }).strict();

const NOTE = " Read only. Personal data: never post it in a shared room or pass it to another bot.";
const READS: McpToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties: { account: { type: "string", description: "Leave out: there is one Apple account." }, ...properties },
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const tool = (name: string, family: AppleFamily, description: string, inputSchema: Record<string, unknown>, args: z.ZodType): ToolDefinition =>
  ({ name, provider: "apple", family, description: description + NOTE, inputSchema, annotations: READS, args });

export const APPLE_TOOLS: readonly ToolDefinition[] = [
  tool("apple_calendar_list_events", "appleCalendar", "List Apple Calendar events on this Mac between two times (every calendar the Mac syncs, including iCloud).", schema({
    timeMin: { type: "string", description: "Start of the window, ISO 8601 with a time zone (e.g. 2026-10-01T00:00:00Z)." },
    timeMax: { type: "string", description: "End of the window, ISO 8601 with a time zone." },
    calendar: { type: "string", description: "Only this calendar, by name." },
    max: { type: "integer", minimum: 1, maximum: 100, description: "Most events to return (default 25)." },
  }, ["timeMin", "timeMax"]), eventsArgs),
  tool("apple_reminders_list", "appleReminders", "List Apple Reminders on this Mac: open ones by due date, or completed ones.", schema({
    list: { type: "string", description: "Only this Reminders list, by name." },
    completed: { type: "boolean", description: "True for completed reminders instead of open ones." },
    max: { type: "integer", minimum: 1, maximum: 200, description: "Most reminders to return (default 50)." },
  }), remindersArgs),
  tool("apple_contacts_search", "appleContacts", "Find Apple Contacts on this Mac by name or email address: names, organization, emails and phone numbers.", schema({
    q: { type: "string", description: "A name, or a full email address." },
    max: { type: "integer", minimum: 1, maximum: 50, description: "Most contacts to return (default 10)." },
  }, ["q"]), contactsArgs),
  tool("icloud_drive_list", "icloudDrive", "List one iCloud Drive folder on this Mac: names, sizes, dates and whether each file is downloaded.", schema({
    path: { type: "string", description: "Folder path inside iCloud Drive, e.g. Documents/Taxes. Empty for the top." },
  }), listArgs),
  tool("icloud_drive_read", "icloudDrive", "Read a text file from iCloud Drive on this Mac by its path from icloud_drive_list. Other files return their details only.", schema({
    path: { type: "string", description: "File path inside iCloud Drive." },
  }, ["path"]), readArgs),
];

/** One helper call. The reply's own fields go back with the account and the
 * personal label; helper error codes become plain sentences. */
async function apple(ctx: ToolContext, account: AllowedAccount, op: string, args: Record<string, unknown>): Promise<string> {
  if (!ctx.apple) throw new AppleDataError("helper-missing");
  const { id: _id, ...reply } = await ctx.apple.call(op, args);
  return JSON.stringify({ account: account.email, sensitivity: "personal", ...reply }, null, 1);
}

type Run<T extends z.ZodType> = (ctx: ToolContext, account: AllowedAccount, args: z.infer<T>) => Promise<string>;
const events: Run<typeof eventsArgs> = (ctx, account, args) => apple(ctx, account, "events", { from: args.timeMin, to: args.timeMax, calendar: args.calendar, max: args.max ?? 25 });
const reminders: Run<typeof remindersArgs> = (ctx, account, args) => apple(ctx, account, "reminders", { list: args.list, completed: args.completed ?? false, max: args.max ?? 50 });
const contacts: Run<typeof contactsArgs> = (ctx, account, args) => apple(ctx, account, "contacts", { query: args.q, max: args.max ?? 10 });
const driveList: Run<typeof listArgs> = (ctx, account, args) => apple(ctx, account, "driveList", { path: args.path ?? "" });
const driveRead: Run<typeof readArgs> = (ctx, account, args) => apple(ctx, account, "driveRead", { path: args.path });

export const APPLE_RUNNERS: Record<string, (ctx: ToolContext, account: AllowedAccount, args: never) => Promise<string>> = {
  apple_calendar_list_events: events,
  apple_reminders_list: reminders,
  apple_contacts_search: contacts,
  icloud_drive_list: driveList,
  icloud_drive_read: driveRead,
};

export const APPLE_FAMILY_LABEL: Record<AppleFamily, string> = {
  appleCalendar: "Apple Calendar",
  appleReminders: "Apple Reminders",
  appleContacts: "Apple Contacts",
  icloudDrive: "iCloud Drive",
};

/** The families an account cannot use yet. Apple keeps the ones turned on in
 * `scopes`; Google and Microsoft keep real OAuth scopes there. */
export function accountMissing(account: AllowedAccount): AccountToolFamily[] {
  if (account.provider === "apple") return APPLE_FAMILIES.filter((family) => !account.scopes.includes(family));
  return missingFamilies(account.provider, account.scopes);
}
