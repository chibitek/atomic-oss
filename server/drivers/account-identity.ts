// Who an engine is signed in as, for the engines whose CLI has no status
// command that says so. Each reader opens the one file that CLI wrote at
// sign-in, on this computer, and keeps display fields only: an email, a team
// name. It never returns, logs or copies a token or key, and it makes no
// network call. A file that is missing, damaged or ambiguous names nobody:
// the row then shows nothing rather than a guess.
//
// Claude and Codex report their account through their own status commands
// (claude-auth-status.ts, codex-identity.ts) and do not come through here.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { DriverCreateInput, ProviderDriver, ProviderSnapshot } from "../contracts.ts";

export type AccountIdentity = NonNullable<ProviderSnapshot["account"]>;
type Env = Readonly<Record<string, string | undefined>>;
export type AccountReader = (env: Env) => AccountIdentity | undefined;

const MAX_FILE_BYTES = 512 * 1024;
const MAX_FIELD = 200;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const hasControl = (text: string): boolean => [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

function field(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text && text.length <= MAX_FIELD && !hasControl(text) ? text : undefined;
}

function email(value: unknown): string | undefined {
  const text = field(value);
  return text && EMAIL.test(text) ? text : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function readJson(path: string): unknown {
  try {
    if (statSync(path).size > MAX_FILE_BYTES) return undefined;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const home = (env: Env): string => env.HOME?.trim() || homedir();
const set = (value: string | undefined): boolean => Boolean(value?.trim());

/** Grok Build: `<GROK_HOME or ~/.grok>/auth.json` holds one login per issuer,
 * each with the account's email. Two different emails is not an answer. */
export const grokAccount: AccountReader = (env) => {
  const file = readJson(join(env.GROK_HOME?.trim() || join(home(env), ".grok"), "auth.json"));
  if (!isRecord(file)) return undefined;
  const emails = new Map<string, string>();
  for (const login of Object.values(file)) {
    const found = isRecord(login) ? email(login.email) : undefined;
    if (found) emails.set(found.toLowerCase(), found);
  }
  const [only] = [...emails.values()];
  return only && emails.size === 1 ? { email: only } : undefined;
};

/** Cursor CLI: `~/.cursor/cli-config.json` records `authInfo` at sign-in. A
 * key or token in the environment wins over that login, so its email would
 * be the wrong one to show. */
export const cursorAccount: AccountReader = (env) => {
  if (set(env.CURSOR_API_KEY)) return { method: "api-key" };
  if (set(env.CURSOR_AUTH_TOKEN)) return undefined;
  const file = readJson(join(home(env), ".cursor", "cli-config.json"));
  const info = isRecord(file) && isRecord(file.authInfo) ? file.authInfo : undefined;
  if (!info) return undefined;
  const address = email(info.email);
  const organization = field(info.teamName);
  if (!address && !organization) return undefined;
  return { ...(address ? { email: address } : {}), ...(organization ? { organization } : {}) };
};

/** Gemini CLI: `~/.gemini/google_accounts.json` names the active Google
 * account. Past accounts (`old`) are never shown. */
export const geminiAccount: AccountReader = (env) => {
  if (set(env.GEMINI_API_KEY) || set(env.GOOGLE_API_KEY)) return { method: "api-key" };
  const file = readJson(join(home(env), ".gemini", "google_accounts.json"));
  const address = isRecord(file) ? email(file.active) : undefined;
  return address ? { email: address } : undefined;
};

/** The same driver, whose signed-in snapshot also says who is signed in.
 * The identity is read per instance, from that instance's own environment,
 * so two accounts of one provider each show their own. A driver that already
 * reports an account keeps it, and a failed read never fails the snapshot. */
export function withAccountIdentity<Config>(driver: ProviderDriver<Config>, read: AccountReader): ProviderDriver<Config> {
  return {
    ...driver,
    create: async (input: DriverCreateInput<Config>) => {
      const instance = await driver.create(input);
      const env = { ...process.env, ...input.environment };
      const snapshot = async (): Promise<ProviderSnapshot> => {
        const base = await instance.snapshot();
        if (base.state !== "available" || base.authenticated !== true || base.account) return base;
        try {
          const account = read(env);
          return account ? { ...base, account } : base;
        } catch {
          return base;
        }
      };
      // The instance keeps its getters (a live model catalog): only snapshot changes.
      return Object.defineProperties({}, {
        ...Object.getOwnPropertyDescriptors(instance),
        snapshot: { value: snapshot, enumerable: true },
      }) as typeof instance;
    },
  };
}
