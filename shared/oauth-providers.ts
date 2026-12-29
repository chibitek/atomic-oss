// Google and Microsoft accounts that Atomic signs in to itself, and the Apple
// account on this Mac: one row per provider, shared by the server (OAuth,
// tools) and the Settings UI.
//
// Account ids are `${provider}:${stable subject}` so connecting the same
// account again updates it instead of adding a second copy. The email is
// the display name and what a bot passes as `account`.

export const OAUTH_PROVIDER_IDS = ["google", "microsoft"] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number];

/** Apple is used on this Mac through the Apple data helper (electron/resources/
 * apple-data-helper.swift): no sign-in and no token, so it is not an OAuth
 * provider. Its one account is Personal from the moment it is connected. */
export const ACCOUNT_PROVIDER_IDS = [...OAUTH_PROVIDER_IDS, "apple"] as const;
export type AccountProviderId = (typeof ACCOUNT_PROVIDER_IDS)[number];

export type AccountToolFamily = "gmail" | "gmailSend" | "calendar" | "drive" | "outlook" | "outlookCalendar" | "onedrive"
  | "appleCalendar" | "appleCalendarWrite" | "appleReminders" | "appleRemindersWrite" | "appleContacts" | "icloudDrive";

/** Apple families, each turned on by itself (macOS asks for each one). */
export const APPLE_FAMILIES = ["appleCalendar", "appleCalendarWrite", "appleReminders", "appleRemindersWrite", "appleContacts", "icloudDrive"] as const satisfies readonly AccountToolFamily[];
export const APPLE_ACCOUNT_ID = "apple:this-mac";

export interface OAuthProviderDefinition {
  id: OAuthProviderId;
  label: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Loopback host in the redirect URI. Google desktop clients accept
   * 127.0.0.1 with any port; Entra public clients accept localhost with any
   * port when `http://localhost` is registered. */
  redirectHost: "127.0.0.1" | "localhost";
  /** Base scopes. Settings adds every Google tool family by default;
   * explicit family requests support retrying declined permissions.
   * Microsoft includes every family in its base scopes. */
  scopes: readonly string[];
  /** True when a family's scope is requested on its own, added to the
   * existing grant (Google's include_granted_scopes). */
  incremental: boolean;
  /** Extra authorize-request parameters beyond the OAuth/PKCE basics. */
  authorizeParams: Readonly<Record<string, string>>;
  /** Environment variables the client id (and Google's installed-app
   * secret, which is not confidential) are read from. */
  clientIdEnv: string;
  clientSecretEnv?: string;
  /** Which tool families this provider's accounts unlock, and the granted
   * scope each family needs. */
  families: Readonly<Partial<Record<AccountToolFamily, string>>>;
}

/** The narrowest Google scope each tool family needs (see
 * docs/chibitek/google-verification/scope-map.md):
 *   gmail      gmail_search, gmail_read          gmail.readonly   (restricted)
 *   gmailSend  gmail_create_draft, gmail_send_draft  gmail.compose (restricted)
 *   calendar   calendar_list_events, calendar_get_event, calendar_create_event,
 *              calendar_update_event, calendar_delete_event  calendar.events (sensitive)
 *   drive      drive_search, drive_read          drive.readonly   (restricted)
 * drive.file cannot serve drive_search: it only reaches files Atomic created
 * or the person picked in Google's file picker. */
export const GOOGLE_SCOPES = {
  gmail: "https://www.googleapis.com/auth/gmail.readonly",
  gmailSend: "https://www.googleapis.com/auth/gmail.compose",
  calendar: "https://www.googleapis.com/auth/calendar.events",
  drive: "https://www.googleapis.com/auth/drive.readonly",
} as const;

/** Broader Google scopes an older Atomic (or another grant) may already
 * hold, and the narrower ones each covers, so accounts connected before the
 * scopes were narrowed keep working without signing in again. */
export const GOOGLE_BROADER_SCOPES: Readonly<Record<string, readonly string[]>> = {
  "https://mail.google.com/": [GOOGLE_SCOPES.gmail, GOOGLE_SCOPES.gmailSend],
  "https://www.googleapis.com/auth/gmail.modify": [GOOGLE_SCOPES.gmail, GOOGLE_SCOPES.gmailSend],
  "https://www.googleapis.com/auth/calendar": [GOOGLE_SCOPES.calendar],
  "https://www.googleapis.com/auth/drive": [GOOGLE_SCOPES.drive],
};

/** Identity only: what "Sign in with Google" asks for. Non-sensitive, so it
 * needs brand verification but no security assessment. */
export const GOOGLE_SIGN_IN_SCOPES = ["openid", "email", "profile"] as const;

export const MICROSOFT_SCOPES = {
  mailReadWrite: "Mail.ReadWrite",
  mailSend: "Mail.Send",
  calendars: "Calendars.ReadWrite",
  files: "Files.Read.All",
} as const;

export const OAUTH_PROVIDERS: Readonly<Record<OAuthProviderId, OAuthProviderDefinition>> = {
  google: {
    id: "google",
    label: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    redirectHost: "127.0.0.1",
    scopes: GOOGLE_SIGN_IN_SCOPES,
    incremental: true,
    authorizeParams: { access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true" },
    clientIdEnv: "ATOMIC_GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnv: "ATOMIC_GOOGLE_OAUTH_CLIENT_SECRET",
    families: { gmail: GOOGLE_SCOPES.gmail, gmailSend: GOOGLE_SCOPES.gmailSend, calendar: GOOGLE_SCOPES.calendar, drive: GOOGLE_SCOPES.drive },
  },
  microsoft: {
    id: "microsoft",
    label: "Microsoft",
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    redirectHost: "localhost",
    scopes: [
      "offline_access", "openid", "profile", "email", "User.Read",
      MICROSOFT_SCOPES.mailReadWrite, MICROSOFT_SCOPES.mailSend, MICROSOFT_SCOPES.calendars, MICROSOFT_SCOPES.files,
    ],
    incremental: false,
    authorizeParams: { prompt: "select_account", response_mode: "query" },
    clientIdEnv: "ATOMIC_MICROSOFT_OAUTH_CLIENT_ID",
    families: {
      outlook: MICROSOFT_SCOPES.mailReadWrite,
      outlookCalendar: MICROSOFT_SCOPES.calendars,
      onedrive: MICROSOFT_SCOPES.files,
    },
  },
};

export function isOAuthProviderId(value: unknown): value is OAuthProviderId {
  return typeof value === "string" && (OAUTH_PROVIDER_IDS as readonly string[]).includes(value);
}

export const ACCOUNT_ID = /^(google|microsoft|apple):[A-Za-z0-9._-]{1,200}$/;

export function accountProvider(accountId: string): OAuthProviderId | null {
  const provider = accountId.slice(0, accountId.indexOf(":"));
  return ACCOUNT_ID.test(accountId) && isOAuthProviderId(provider) ? provider : null;
}

/** A connected account as every client sees it: never a token. */
export interface ConnectedAccount {
  id: string;
  provider: AccountProviderId;
  email: string;
  name?: string;
  addedAt: number;
  /** "reauth" once the provider refused the saved sign-in. */
  status: "ok" | "reauth";
  /** Tool families this account has not allowed. For Google that is the
   * normal state until the person turns a family on; for Microsoft it means
   * the permission was unticked on the consent screen. */
  missing?: AccountToolFamily[];
  /** The families this account can have, when it is not all of its provider's. */
  families?: AccountToolFamily[];
}

export interface AccountsProviderStatus {
  id: AccountProviderId;
  label: string;
  /** False when this build has no OAuth client id for the provider. */
  configured: boolean;
  accounts: ConnectedAccount[];
  /** Apple without a Mac: signs in to iCloud with an Apple ID and an app-specific password. */
  signIn?: "apple-id";
}

export interface AccountsStatus {
  /** Where refresh tokens live: the desktop's OS-encrypted store, an
   * encrypted file in the data folder, or nowhere this launch. */
  storage: "desktop" | "file" | "unavailable";
  /** How company bots receive connected accounts (shared/oauth-account-grants.ts).
   * Always present on GET /api/accounts; absent only on the bare manager's
   * status() (tests, server internals). */
  botGrant?: "opt-in" | "all-company-bots";
  providers: AccountsProviderStatus[];
}

/** The tool families a provider can turn on one at a time (Google, Apple),
 * in a stable order for the UI. Empty for a provider that asks for all at
 * sign-in. */
export function incrementalFamilies(provider: AccountProviderId): AccountToolFamily[] {
  if (provider === "apple") return [...APPLE_FAMILIES];
  const definition = OAUTH_PROVIDERS[provider];
  return definition.incremental ? (Object.keys(definition.families) as AccountToolFamily[]) : [];
}

export function isAccountToolFamily(provider: AccountProviderId, value: unknown): value is AccountToolFamily {
  if (provider === "apple") return (APPLE_FAMILIES as readonly unknown[]).includes(value);
  return typeof value === "string" && Object.hasOwn(OAUTH_PROVIDERS[provider].families, value);
}

export type AccountConnectState = "waiting" | "finishing" | "connected" | "failed" | "cancelled" | "expired";

export interface AccountConnectSession {
  id: string;
  provider: OAuthProviderId;
  /** The tool families this sign-in asks for on top of signing in. */
  families?: AccountToolFamily[];
  state: AccountConnectState;
  /** The consent page to open; present while waiting. */
  url?: string;
  email?: string;
  error?: string;
  expiresAt: number;
}

/** A bot's allowed accounts: absent or empty means none. Accounts are
 * opt-in per bot because they reach private mail, calendars and files. */
export function botAccountIds(bot: { accounts?: string[] }): string[] {
  return Array.isArray(bot.accounts) ? bot.accounts.filter((id) => ACCOUNT_ID.test(id)) : [];
}
