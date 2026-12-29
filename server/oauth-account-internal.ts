// The two internal routes behind accounts-proxy.ts. index.ts has already
// matched the caller's turn capability (kind "accounts") and re-read the
// bot; this decides, on every call, which accounts that bot may touch.
import { z } from "zod";

import { accountProvider, botAccountIds, type AccountProviderId } from "../shared/oauth-providers.ts";
import type { AppleDataClient } from "./apple-data.ts";
import type { OAuthAccounts } from "./oauth-accounts.ts";
import { providerLabel } from "./apple-account-tools.ts";
import { ACCOUNT_TOOLS, accountToolList, runAccountTool, type AllowedAccount } from "./oauth-account-tools.ts";
import type { ApproveSend } from "./send-gate.ts";

/** OAuth accounts plus the Apple account on this Mac (see index.ts). */
export type AccountsManager = Pick<OAuthAccounts, "accessToken" | "invalidate"> & { account(id: string): AllowedAccount | null };

/** The connected accounts this bot may use, right now. */
export function allowedAccounts(bot: { accounts?: string[] }, accounts: AccountsManager): AllowedAccount[] {
  return botAccountIds(bot).flatMap((id) => {
    const account = accounts.account(id);
    return account ? [account] : [];
  });
}

export function allowedProviders(allowed: readonly AllowedAccount[]): AccountProviderId[] {
  return [...new Set(allowed.map((account) => account.provider))];
}

const CALENDAR_LISTS = new Set(["calendar_list_events", "outlook_calendar_list_events", "apple_calendar_list_events"]);
const calendarResult = z.object({ account: z.string().optional(), timeZone: z.string().nullish(), events: z.array(z.object({ start: z.string().optional(), end: z.string().optional() })) });

/** A calendar listing cut to busy times. Anything unexpected shares nothing. */
function busyTimes(text: string): string | null {
  try {
    const { account, timeZone, events } = calendarResult.parse(JSON.parse(text));
    return JSON.stringify({ account, timeZone, busy: events.map(({ start, end }) => ({ start, end })) });
  } catch {
    return null;
  }
}

const callSchema = z.object({ name: z.string().min(1).max(100), arguments: z.unknown().optional() }).strict();

export interface InternalResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function accountsInternalResponse(input: {
  method: string;
  path: string;
  body?: unknown;
  bot: { accounts?: string[] };
  accounts: AccountsManager;
  apple?: AppleDataClient;
  fetch?: typeof fetch;
  /** A Channel turn whose owner shares free/busy but not accounts: only the
   * calendar listings, cut to busy times. */
  calendarTimesOnly?: boolean;
  /** The send card for this caller's own conversation; every send needs it. */
  approveSend?: ApproveSend;
}): Promise<InternalResponse | null> {
  const allowed = allowedAccounts(input.bot, input.accounts);
  if (input.method === "GET" && input.path === "/api/internal/accounts/tools") {
    return { status: 200, body: { tools: accountToolList(allowedProviders(allowed)).filter((tool) => !input.calendarTimesOnly || CALENDAR_LISTS.has(tool.name)) } };
  }
  if (input.method !== "POST" || input.path !== "/api/internal/accounts/call") return null;
  const parsed = callSchema.safeParse(input.body);
  if (!parsed.success) return { status: 400, body: { error: "invalid tool call" } };
  if (!allowed.length && parsed.data.name !== "list_accounts") return { status: 403, body: { error: "This bot is not allowed to use any connected account." } };
  if (input.calendarTimesOnly && !CALENDAR_LISTS.has(parsed.data.name)) return { status: 403, body: { error: "Only the times your owner is busy are shared here." } };
  const tool = ACCOUNT_TOOLS.find((entry) => entry.name === parsed.data.name);
  if (tool?.provider && !allowed.some((account) => account.provider === tool.provider)) {
    return { status: 403, body: { error: `This bot is not allowed to use ${tool.provider === "apple" ? "Apple data" : `a ${providerLabel(tool.provider)} account`}.` } };
  }
  const requested = (parsed.data.arguments as { account?: unknown } | undefined)?.account;
  if (typeof requested === "string" && requested.trim()) {
    const wanted = requested.trim().toLowerCase();
    const permitted = allowed.some((account) => account.email.toLowerCase() === wanted || account.id === requested.trim());
    if (!permitted) {
      const known = accountProvider(requested.trim()) !== null || wanted.includes("@");
      return {
        status: 403,
        body: { error: `This bot may not use ${known ? requested.trim().slice(0, 320) : "that account"}. Allowed accounts: ${allowed.map((account) => account.email).join(", ")}.` },
      };
    }
  }
  const outcome = await runAccountTool({
    allowed,
    accessToken: (id) => input.accounts.accessToken(id),
    invalidate: (id) => input.accounts.invalidate(id),
    ...(input.apple ? { apple: input.apple } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
    ...(input.approveSend ? { approveSend: input.approveSend } : {}),
  }, parsed.data.name, parsed.data.arguments);
  if (input.calendarTimesOnly && !outcome.isError) {
    const busy = busyTimes(outcome.text);
    return busy === null ? { status: 502, body: { error: "The calendar could not be read as busy times." } } : { status: 200, body: { text: busy, isError: false } };
  }
  return { status: 200, body: { text: outcome.text, isError: outcome.isError } };
}
