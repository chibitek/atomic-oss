import { apiProviderFor } from "./vault-api-providers.ts";
import { vaultOrigin, type VaultInput } from "./vault.ts";

type Login = Extract<VaultInput, { kind: "login" }>;
type ApiKey = Extract<VaultInput, { kind: "apiKey" }>;

export class VaultCsvError extends Error {}

/** RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim()));
}

// Header names used by Chrome, Edge, Safari/Apple Passwords, Firefox,
// 1Password, Bitwarden, LastPass, Dashlane, Proton Pass, NordPass, RoboForm.
// Earlier names win, so a "username" column beats an "email" column.
const COLUMNS = {
  url: ["url", "login_uri", "website", "web site", "uri", "login url"],
  username: ["username", "login_username", "user name", "login", "user", "login name", "email", "e-mail"],
  password: ["password", "login_password", "pwd", "pass"],
  name: ["name", "title", "account"],
  type: ["type"],
  // An API token: its own column, or a row whose type says so. `header` and
  // `prefix` say how it is sent when that is not "Authorization: Bearer".
  token: ["token", "api token", "api_token", "api key", "api_key", "apikey", "access token", "access_token", "credential", "secret", "key"],
  header: ["header", "header name"],
  prefix: ["prefix", "scheme"],
  // The vault, folder or tag a row was filed under, so an import can take one.
  group: ["vault", "folder", "grouping", "collections", "collection", "category", "tags"],
} as const;

/** A row's type that means an API token, not a login ("API Credential",
 * "token", "secret key"). */
const TOKEN_TYPE = /api|token|key|credential|secret/;
const TOKEN_VALUE = /^[\x21-\x7E]{1,8192}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const PREFIX = /^[\x20-\x7E]{0,32}$/;

/** Logins and API tokens from a CSV export. Notes, TOTP seeds and custom
 * fields are dropped: they can hold secrets and hints are not secret.
 *
 * A login needs a website, username and password. An API token is a row
 * with a token: in a token column, in the password column when the row's
 * type says it is a token, or a password saved under a name alone (no
 * website and no username, how many people keep API keys). With a website
 * it is bound to that website, sent as "Authorization: Bearer <token>"
 * unless `header` and `prefix` columns say otherwise. With no website, a
 * name Atomic knows (shared/vault-api-providers.ts) binds it to that
 * provider's API with the header it asks for; any other is saved with no
 * address, which no bot can use until the person adds one (`needAddress`
 * counts those). Other rows are counted in `skipped`. Imported items may be
 * used by every bot of the person (allBots). */
export function vaultLoginsFromCsv(text: string, group?: string): { logins: Login[]; apiKeys: ApiKey[]; skipped: number; needAddress: number } {
  const [header, ...rows] = parseCsv(text);
  if (!header) return { logins: [], apiKeys: [], skipped: 0, needAddress: 0 };
  const groupAt = columnIndex(header, "group");
  const col = (key: keyof typeof COLUMNS) => columnIndex(header, key);
  const at = { url: col("url"), username: col("username"), password: col("password"), name: col("name"), type: col("type"),
    token: col("token"), header: col("header"), prefix: col("prefix") };
  if (at.token < 0 && at.password < 0) throw new VaultCsvError("This CSV has no password or token column.");
  const logins: Login[] = [];
  const apiKeys: ApiKey[] = [];
  let skipped = 0;
  let needAddress = 0;
  for (const row of rows) {
    const cell = (index: number) => (index >= 0 ? row[index] ?? "" : "").trim();
    if (group && !groupsOf(cell(groupAt)).includes(group)) continue;
    const type = cell(at.type).toLowerCase();
    const raw = cell(at.url).split(/[\s,]+/)[0] ?? "";
    // Old entries saved as http:// or a bare domain are filled over HTTPS.
    const website = raw ? vaultOrigin(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw.replace(/^http:\/\//i, "https://") : `https://${raw}`) : null;
    const username = cell(at.username);
    const password = at.password >= 0 ? row[at.password] ?? "" : "";
    const name = cell(at.name);
    // A password kept under a name alone, with no website and no username, is an API key.
    const nameOnly = !raw && !username && Boolean(name) && type !== "login";
    const token = cell(at.token) || ((type !== "login" && TOKEN_TYPE.test(type)) || nameOnly ? password.trim() : "");
    if (raw && !website) { skipped++; continue; }
    const label = (name || (website ? new URL(website).hostname : "")).slice(0, 200);
    if (token) {
      const known = website ? undefined : apiProviderFor(label);
      const sentIn = cell(at.header) || known?.header || "Authorization";
      // The prefix keeps its trailing space ("Bearer "), so it is not trimmed.
      const prefix = at.prefix >= 0 ? row[at.prefix] ?? "" : cell(at.header) ? "" : known ? known.prefix : "Bearer ";
      if (!label || !TOKEN_VALUE.test(token) || !HEADER_NAME.test(sentIn) || !PREFIX.test(prefix)) { skipped++; continue; }
      const origins = website ? [website] : known ? [...known.origins] : [];
      if (!origins.length) needAddress++;
      apiKeys.push({ kind: "apiKey", label, hints: "", botIds: [], allBots: true, expiresAt: null, origins, header: sentIn, prefix, secret: token });
      continue;
    }
    if (!website || (type && type !== "login") || !username || !password || username.length > 320 || password.length > 4096) { skipped++; continue; }
    logins.push({ kind: "login", label, hints: "", botIds: [], allBots: true, expiresAt: null, website, username, password });
  }
  return { logins, apiKeys, skipped, needAddress };
}

function columnIndex(header: string[], key: keyof typeof COLUMNS): number {
  const names = header.map((cell) => cell.trim().toLowerCase());
  for (const name of COLUMNS[key]) { const index = names.indexOf(name); if (index >= 0) return index; }
  return -1;
}

// Tags arrive as "a, b" or "a;b"; a vault or folder name is one value.
const groupsOf = (cell: string) => cell.split(/[,;]/).map((part) => part.trim()).filter(Boolean);

/** Vaults, folders or tags in the export with their row counts, so the
 * person can import one instead of everything. Empty when there is no
 * such column. Runs on the device that picked the file. */
export function vaultCsvGroups(text: string): { name: string; count: number }[] {
  const [header, ...rows] = parseCsv(text);
  const at = header ? columnIndex(header, "group") : -1;
  if (at < 0) return [];
  const counts = new Map<string, number>();
  for (const row of rows) for (const name of groupsOf(row[at] ?? "")) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}
