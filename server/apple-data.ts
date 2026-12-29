// The Apple account on this Mac: a client for the Apple data helper
// (electron/resources/apple-data-helper.swift, line-delimited JSON like
// apple-intelligence.ts) and the account record Settings → Accounts shows.
// There is no token: macOS's own permission for each family is the grant.
// The record lives in config.json (`appleAccount`), never in the token vault.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";

import { APPLE_ACCOUNT_ID, APPLE_FAMILIES, type AccountToolFamily, type AccountsProviderStatus, type ConnectedAccount } from "../shared/oauth-providers.ts";
import type { AccountsManager } from "./oauth-account-internal.ts";
import { withPersonalConnection, type PersonalConfig } from "./personal-bot.ts";
import type { ICloudCalendar } from "./icloud-calendar/account.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import type { AccountRouteDeps } from "./routes/accounts.ts";

export type AppleFamily = (typeof APPLE_FAMILIES)[number];

export type AppleReply = Record<string, unknown>;

export interface AppleDataClient {
  /** One request; rejects with an AppleDataError on an `error` reply. */
  call(op: string, args?: Record<string, unknown>): Promise<AppleReply>;
  dispose(): void;
}

export class AppleDataError extends Error {
  readonly code: string;
  constructor(code: string, message = appleErrorMessage(code)) {
    super(message);
    this.name = "AppleDataError";
    this.code = code;
  }
}

const MESSAGES: Record<string, string> = {
  "helper-missing": "This build of Atomic cannot read Apple data on this computer.",
  "helper-failed": "Atomic's Apple data reader stopped unexpectedly. Try again.",
  "timeout": "Reading Apple data took too long.",
  "not-authorized": "macOS has not allowed Atomic to read this. Ask the person to turn it on in Settings → Accounts, or allow Atomic in System Settings → Privacy & Security.",
  "unavailable": "iCloud Drive is not set up on this Mac.",
  "bad-date": "timeMin and timeMax must be ISO 8601 date-times with a time zone.",
  "bad-window": "timeMax must be after timeMin.",
  "bad-path": "That path is outside iCloud Drive.",
  "bad-query": "Give a name or email address to look for.",
  "no-such-calendar": "There is no calendar with that name.",
  "no-such-list": "There is no Reminders list with that name.",
  "mac-only": "That is only available on a Mac.",
  "which-calendar": "Say which calendar to use: a name or id from apple_calendar_list_calendars.",
  "bad-event-times": "start and end must both be dates (an all-day event) or both be times with a time zone.",
  "bad-event-window": "end must be after start. For an all-day event, end is the day after its last day.",
  "ambiguous-calendar": "More than one calendar has that name. Use the id from apple_calendar_list_calendars.",
  "calendar-read-only": "That calendar cannot be changed: it is shared read only or a subscription.",
  "no-such-event": "That event is not in the calendar any more. List the events again.",
  "which-occurrence": "That event repeats. Give occurrence: the listed start of the one to change.",
  "has-guests": "That event has guests, and changing it would email them. Ask the person to change it in Calendar.",
  "save-failed": "Calendar did not save the event, so nothing changed.",
  "reminder-not-saved": "Reminders did not save it, so nothing was added.",
  "reminders-write-timeout": "Reminders took too long. It may have been added: list the reminders before trying again.",
  "write-timeout": "Calendar took too long. The event may have been saved: list the events before trying again.",
  "not-a-folder": "That path is not a folder in iCloud Drive.",
  "not-a-file": "That path is a folder, not a file.",
};

export function appleErrorMessage(code: string): string {
  return MESSAGES[code] ?? `Reading Apple data failed (${code}).`;
}

const HELPER = join("Atomic Apple Data.app", "Contents", "MacOS", "apple-data-helper");

/** Where the helper is, or null on a build or machine without it. */
export function resolveAppleDataHelper(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  serverRoot: string = SERVER_ROOT,
): string | null {
  if (platform !== "darwin") return null;
  const candidates = [
    env.ATOMIC_APPLE_DATA_HELPER,
    env.OMB_RESOURCES_PATH && join(env.OMB_RESOURCES_PATH, HELPER),
    join(serverRoot, "..", HELPER),
    join(serverRoot, "..", "dist-native", arch, HELPER),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

/** A long-lived helper, started on first use and again after it exits. The
 * helper answers in order, but replies are matched by id all the same. */
export function createAppleDataClient(options: { command: string | null; args?: string[]; requestTimeoutMs?: number }): AppleDataClient {
  const pending = new Map<string, { resolve: (reply: AppleReply) => void; reject: (error: Error) => void }>();
  let child: ChildProcessWithoutNullStreams | null = null;
  let counter = 0;

  const failAll = (error: Error) => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  const start = () => {
    if (child) return child;
    const proc = spawn(options.command!, options.args ?? [], { stdio: ["pipe", "pipe", "pipe"] });
    child = proc;
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 8_000_000) return void proc.kill();
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        let message: unknown;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message || typeof message !== "object" || Array.isArray(message)) continue;
        const reply = message as AppleReply;
        const entry = typeof reply.id === "string" ? pending.get(reply.id) : undefined;
        if (!entry) continue;
        pending.delete(reply.id as string);
        if (typeof reply.error === "string") entry.reject(new AppleDataError(reply.error));
        else entry.resolve(reply);
      }
    });
    proc.stderr.resume();
    const gone = () => {
      if (child !== proc) return;
      child = null;
      failAll(new AppleDataError("helper-failed"));
    };
    proc.on("error", gone);
    proc.on("exit", gone);
    proc.stdin.on("error", () => {});
    return proc;
  };

  return {
    call(op, args = {}) {
      if (!options.command) return Promise.reject(new AppleDataError("helper-missing"));
      const id = `a${++counter}`;
      return new Promise<AppleReply>((resolve, reject) => {
        // A permission prompt waits for the person, so allow it minutes.
        const timer = setTimeout(() => {
          if (pending.delete(id)) reject(new AppleDataError(op === "eventCreate" || op === "eventUpdate" ? "write-timeout" : op === "reminderCreate" ? "reminders-write-timeout" : "timeout"));
        }, options.requestTimeoutMs ?? (op === "request" ? 300_000 : 60_000));
        pending.set(id, {
          resolve: (reply) => { clearTimeout(timer); resolve(reply); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        });
        try {
          start().stdin.write(`${JSON.stringify({ ...args, op, id })}\n`);
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    dispose() {
      failAll(new AppleDataError("helper-failed"));
      const proc = child;
      child = null;
      proc?.stdin.end();
      proc?.kill();
    },
  };
}

// ── the account ──────────────────────────────────────────────────────────

export interface AppleAccountRecord {
  addedAt: number;
  families: AppleFamily[];
}

const isAppleFamily = (value: unknown): value is AppleFamily => (APPLE_FAMILIES as readonly unknown[]).includes(value);

export function appleAccountRecord(raw: unknown): AppleAccountRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as { addedAt?: unknown; families?: unknown };
  if (typeof value.addedAt !== "number" || !Number.isFinite(value.addedAt)) return null;
  const families = Array.isArray(value.families) ? [...new Set(value.families.filter(isAppleFamily))] : [];
  return { addedAt: value.addedAt, families };
}

/** The display name the person and bots see; there is no Apple ID email on
 * this path, and a bot never needs one: there is only one Apple account. */
export const APPLE_ACCOUNT_LABEL = "iCloud on this Mac";

/** Where the Apple data comes from, and which families it has. */
export interface AppleSource {
  label: string;
  offers: readonly AppleFamily[];
  /** iCloud refused the saved sign-in. */
  reauth?: boolean;
}
const THIS_MAC: AppleSource = { label: APPLE_ACCOUNT_LABEL, offers: APPLE_FAMILIES };
/** Without the Mac helper: iCloud's calendars, by Apple ID (icloud-calendar/account.ts). */
const ICLOUD_FAMILIES = ["appleCalendar", "appleCalendarWrite"] as const satisfies readonly AppleFamily[];

/** The account in the same shape the tools use for Google and Microsoft.
 * `scopes` holds the families turned on, so a family check reads alike. */
export function appleAllowedAccount(record: AppleAccountRecord, source: AppleSource = THIS_MAC) {
  return {
    id: APPLE_ACCOUNT_ID, provider: "apple" as const, email: source.label, addedAt: record.addedAt, scopes: [...record.families], offers: source.offers,
    ...(source.reauth ? { status: "reauth" as const } : {}),
  };
}

export type AppleAccount = ReturnType<typeof appleAllowedAccount>;

export function appleConnectedAccount(record: AppleAccountRecord, source: AppleSource = THIS_MAC): ConnectedAccount {
  const missing = source.offers.filter((family) => !record.families.includes(family));
  return { id: APPLE_ACCOUNT_ID, provider: "apple", email: source.label, addedAt: record.addedAt, status: source.reauth ? "reauth" : "ok", ...(source === THIS_MAC ? {} : { families: [...source.offers] }), ...(missing.length ? { missing: missing as AccountToolFamily[] } : {}) };
}

export function appleProviderStatus(record: AppleAccountRecord | null, configured: boolean, source: AppleSource = THIS_MAC): AccountsProviderStatus {
  return { id: "apple", label: "Apple", configured, accounts: record ? [appleConnectedAccount(record, source)] : [], ...(source === THIS_MAC ? {} : { signIn: "apple-id" as const }) };
}

/** The macOS permission a family rests on: changing uses the same one as reading. */
const readFamily = (family: AppleFamily): AppleFamily =>
  family === "appleCalendarWrite" ? "appleCalendar" : family === "appleRemindersWrite" ? "appleReminders" : family;

/** The record after one family is turned on. */
export function withAppleFamily(record: AppleAccountRecord | null, family: AppleFamily, now: number): AppleAccountRecord {
  const current = record ?? { addedAt: now, families: [] };
  // A bot must see what it changes, so turning on changes turns on reading too.
  const reads = readFamily(family);
  const wanted: AppleFamily[] = reads === family ? [family] : [reads, family];
  return { ...current, families: [...new Set([...current.families, ...wanted])] };
}

/** Everything index.ts needs for the Apple account: the account manager bots
 * are checked against (OAuth plus Apple), the helper client, and the
 * Settings → Accounts routes. Without the helper, `icloud` serves the same
 * calendar tools from an Apple ID. The record lives in
 * the Personal settings, and the account is marked Personal when added, so
 * only the Private Bot can be given it (connectionsFor keeps company bots out). */
export function createAppleAccount(deps: {
  oauth: AccountsManager;
  personal(): PersonalConfig;
  savePersonal(value: PersonalConfig): void;
  helper?: string | null;
  icloud?: ICloudCalendar;
}) {
  const helper = deps.helper === undefined ? resolveAppleDataHelper() : deps.helper;
  const icloud = helper ? undefined : deps.icloud;
  const client: AppleDataClient = icloud ?? createAppleDataClient({ command: helper });
  const source = (): AppleSource => icloud ? { label: "iCloud Calendar", offers: ICLOUD_FAMILIES, reauth: icloud.problem() } : THIS_MAC;
  const stored = () => icloud && !icloud.signedIn() ? null : deps.personal().appleAccount ?? null;
  const save = (record: AppleAccountRecord | null) =>
    deps.savePersonal({ ...withPersonalConnection(deps.personal(), "accounts", APPLE_ACCOUNT_ID, record !== null), appleAccount: record ?? undefined });
  const routes: AccountRouteDeps["apple"] = helper || icloud ? {
    status: () => appleProviderStatus(stored(), true, source()),
    ...(icloud ? { signIn: async (appleId: string, password: string) => {
      const refused = await icloud.signIn(appleId, password);
      if (refused) return refused;
      if (!stored()) save(withAppleFamily(null, "appleCalendar", Date.now()));
      return null;
    } } : {}),
    turnOn: async (family) => {
      if (!(source().offers as readonly AccountToolFamily[]).includes(family)) return appleErrorMessage("mac-only");
      let reply: AppleReply;
      try {
        reply = await client.call("request", { family: readFamily(family as AppleFamily) });
      } catch (error) {
        return error instanceof AppleDataError ? error.message : "Atomic could not ask macOS for this. Try again.";
      }
      if (icloud && reply.granted !== true) return "Sign in with your Apple ID first.";
      if (reply.granted !== true) return "macOS did not allow Atomic to read this. Allow Atomic in System Settings → Privacy & Security, then try again.";
      const before = stored();
      // Turning on another family keeps whatever Personal choice the person made.
      if (before) deps.savePersonal({ ...deps.personal(), appleAccount: withAppleFamily(before, family as AppleFamily, Date.now()) });
      else save(withAppleFamily(null, family as AppleFamily, Date.now()));
      return null;
    },
    remove: () => {
      if (!stored()) return false;
      icloud?.signOut();
      save(null);
      return true;
    },
  } : undefined;
  const accounts: AccountsManager = {
    account: (id) => {
      if (id !== APPLE_ACCOUNT_ID) return deps.oauth.account(id);
      const current = stored();
      return current ? appleAllowedAccount(current, source()) : null;
    },
    accessToken: (id) => deps.oauth.accessToken(id),
    invalidate: (id) => deps.oauth.invalidate(id),
  };
  return {
    accounts,
    client,
    /** A reminder the person asked for in their own words; false until they turn adding on. */
    remind: async (title: string, at: number | null): Promise<boolean> => {
      if (!helper || !stored()?.families.includes("appleRemindersWrite")) return false;
      await client.call("reminderCreate", { title, ...(at === null ? {} : { due: new Date(at).toISOString() }) });
      return true;
    },
    routes,
    connectedIds: (): string[] => (stored() ? [APPLE_ACCOUNT_ID] : []),
    status: () => appleProviderStatus(stored(), Boolean(helper ?? icloud), source()),
  };
}
