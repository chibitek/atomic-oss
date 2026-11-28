// The two internal routes behind accounts-proxy.ts. index.ts has already
// matched the caller's turn capability (kind "accounts") and re-read the
// bot; this decides, on every call, which accounts that bot may touch.
import { z } from "zod";

import { accountProvider, botAccountIds, type AccountProviderId } from "../shared/oauth-providers.ts";
import type { AppleDataClient } from "./apple-data.ts";
import type { OAuthAccounts } from "./oauth-accounts.ts";
import { providerLabel } from "./apple-account-tools.ts";
import { ACCOUNT_TOOLS, accountToolList, runAccountTool, type AllowedAccount } from "./oauth-account-tools.ts";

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
}): Promise<InternalResponse | null> {
  const allowed = allowedAccounts(input.bot, input.accounts);
  if (input.method === "GET" && input.path === "/api/internal/accounts/tools") {
    return { status: 200, body: { tools: accountToolList(allowedProviders(allowed)) } };
  }
  if (input.method !== "POST" || input.path !== "/api/internal/accounts/call") return null;
  const parsed = callSchema.safeParse(input.body);
  if (!parsed.success) return { status: 400, body: { error: "invalid tool call" } };
  if (!allowed.length && parsed.data.name !== "list_accounts") return { status: 403, body: { error: "This bot is not allowed to use any connected account." } };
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
  }, parsed.data.name, parsed.data.arguments);
  return { status: 200, body: { text: outcome.text, isError: outcome.isError } };
}
