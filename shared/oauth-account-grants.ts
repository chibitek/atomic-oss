// How company bots receive Google and Microsoft accounts from Settings → Accounts.
// Does not touch token storage: only which account ids a bot may use.
import { ACCOUNT_ID, botAccountIds } from "./oauth-providers.ts";

/** all-company-bots (default, decided by Erick 2026-10-15): every company bot
 * may use every non-personal connected account unless that bot set an explicit
 * allowlist. opt-in: the legacy per-bot Access toggle, kept as a workspace
 * escape hatch. Private bots stay opt-in among accounts marked Personal. */
export const ACCOUNT_BOT_GRANT_POLICIES = ["opt-in", "all-company-bots"] as const;
export type AccountBotGrantPolicy = (typeof ACCOUNT_BOT_GRANT_POLICIES)[number];

export function isAccountBotGrantPolicy(value: unknown): value is AccountBotGrantPolicy {
  return typeof value === "string" && (ACCOUNT_BOT_GRANT_POLICIES as readonly string[]).includes(value);
}

/** Account ids a bot may request before personal/company filtering. */
export function effectiveBotAccountIds(input: {
  bot: { accounts?: string[]; personal?: unknown };
  policy: AccountBotGrantPolicy;
  /** Every connected Atomic account id right now. */
  connectedIds: readonly string[];
  /** Ids the person marked Personal (Private Bot only). */
  personalIds: readonly string[];
}): string[] {
  const personal = new Set(input.personalIds.filter((id) => ACCOUNT_ID.test(id)));
  const connected = [...new Set(input.connectedIds.filter((id) => ACCOUNT_ID.test(id)))];
  const company = connected.filter((id) => !personal.has(id));
  const explicit = botAccountIds(input.bot);

  // Private Bot: never company accounts; keep today's explicit opt-in.
  if (input.bot.personal === true) return explicit;

  if (input.policy === "all-company-bots") {
    // An explicit allowlist still wins (least-privilege escape hatch).
    if (explicit.length) return explicit.filter((id) => company.includes(id));
    return company;
  }

  return explicit;
}

/** Providers Atomic already covers in this workspace (any connected account). */
export function connectedAccountProviders(connected: readonly { provider: string }[]): Array<"google" | "microsoft"> {
  const out = new Set<"google" | "microsoft">();
  for (const account of connected) {
    if (account.provider === "google" || account.provider === "microsoft") out.add(account.provider);
  }
  return [...out];
}
