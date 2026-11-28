// Whether a Claude account is signed in, read from the CLI's own
// `claude auth status --json`. Credential storage is deliberately not
// inspected here: Claude Code uses the macOS Keychain for OAuth, a JSON file
// on some platforms, and may gain other backends over time. The CLI's
// machine-readable answer is the source of truth for every backend, with one
// correction for a named account (below).
import type { ProviderSnapshot } from "../contracts.ts";
import { join } from "node:path";
import { execCli } from "../procs.ts";

/** Keep the CLI off the machine's Anthropic profile (the `ant` CLI's store,
 * ~/.config/anthropic, chosen by `ANTHROPIC_PROFILE`) unless this account's
 * own settings name one on purpose.
 *
 * 2026-11-10: that store held an access token that had expired in August
 * and has no refresh token. Claude Code used it, `claude auth status`
 * answered `loggedIn: true, authMethod: "oauth_token"` without checking the
 * expiry, and every turn ended "Login expired · ... re-authenticate your
 * Anthropic profile". Settings showed Claude signed in while it rested as
 * "needs sign-in" every half hour for three days. Pointing the CLI's profile
 * folder at one that never exists leaves it its own login (Keychain or
 * CLAUDE_CONFIG_DIR), so the probe and the turn both tell the truth.
 *
 * The CLI's own tools inherit this, so `ant` or an SDK script a bot runs
 * finds no profile either, like the API keys this launch already removes. */
export function isolateAnthropicProfile(env: NodeJS.ProcessEnv, instanceEnvironment: NodeJS.ProcessEnv, dataDir: string): void {
  if (choseAnthropicProfile(instanceEnvironment)) return;
  delete env.ANTHROPIC_PROFILE;
  env.ANTHROPIC_CONFIG_DIR = join(dataDir, "claude-no-anthropic-profile");
}

/** Whether this account's own settings name an Anthropic profile on purpose:
 * then the profile's token is its sign-in, for a named account too. */
export const choseAnthropicProfile = (instanceEnvironment: NodeJS.ProcessEnv): boolean =>
  Boolean(instanceEnvironment.ANTHROPIC_PROFILE || instanceEnvironment.ANTHROPIC_CONFIG_DIR);

/** Whether a parsed `claude auth status --json` answer is this account's own
 * sign-in.
 *
 * A named account (its own CLAUDE_CONFIG_DIR) with no login of its own is
 * still answered `loggedIn: true, authMethod: "oauth_token"` when the machine
 * has an Anthropic profile (~/.config/anthropic, the `ANTHROPIC_PROFILE`
 * store): the CLI falls back to that profile's token, never checks whether it
 * has expired, and the account's first turn then ends with "Login expired ·
 * ... re-authenticate your Anthropic profile". That token is not this
 * account: claudeEnvironment removes every OAuth token variable for a named
 * account, so an `oauth_token` login there can only be borrowed. The default
 * account keeps the CLI's answer as it is (a token set on purpose in this
 * server's environment is a real sign-in for it). */
export function claudeOwnLogin(status: unknown, namedAccount: boolean): boolean {
  if (!status || typeof status !== "object" || !("loggedIn" in status) || status.loggedIn !== true) return false;
  return !(namedAccount && "authMethod" in status && status.authMethod === "oauth_token");
}

export function claudeAuthStatus(
  cli: string,
  env: NodeJS.ProcessEnv,
  run: typeof execCli = execCli,
  namedAccount = false,
): Promise<{ authenticated: boolean; account?: ProviderSnapshot["account"] }> {
  return new Promise((resolve) => {
    run(cli, ["auth", "status", "--json"], { timeout: 8000, maxBuffer: 65_536, env }, (_error, stdout) => {
      try {
        const status: unknown = JSON.parse(stdout);
        if (!claudeOwnLogin(status, namedAccount)) return resolve({ authenticated: false });
        // Only display identity fields, never the CLI's full auth response.
        const identity = status as { email?: unknown; orgName?: unknown; authMethod?: unknown };
        const boundedText = (value: unknown, max: number): string | undefined =>
          typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value)
            ? value.trim() : undefined;
        const candidateEmail = boundedText(identity.email, 254);
        const email = candidateEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail) ? candidateEmail : undefined;
        const organization = boundedText(identity.orgName, 160);
        // An API key is a workspace decision, not a person: say so instead
        // of showing an empty identity.
        const account = {
          ...(email ? { email } : {}),
          ...(organization ? { organization } : {}),
          ...(identity.authMethod === "api_key" ? { method: "api-key" as const } : {}),
        };
        resolve({ authenticated: true, ...(Object.keys(account).length ? { account } : {}) });
      } catch {
        resolve({ authenticated: false });
      }
    });
  });
}

export async function claudeSignedIn(
  cli: string,
  env: NodeJS.ProcessEnv,
  run: typeof execCli = execCli,
  namedAccount = false,
): Promise<boolean> {
  return (await claudeAuthStatus(cli, env, run, namedAccount)).authenticated;
}
