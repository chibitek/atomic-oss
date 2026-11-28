// Connected Google and Microsoft accounts in credentials.bin.
//
// The embedded server runs the sign-in and owns the refresh tokens while it
// runs; this process only persists them. The server sends the complete
// account map over the private utility-process port after every change, and
// receives the stored map back once, at spawn, in OMB_OAUTH_ACCOUNTS (which
// the server deletes from its environment on boot). The map lives under one
// additive `oauthAccounts` key; no other credential is read or changed.

export const OAUTH_ACCOUNTS_CREDENTIAL_KEY = "oauthAccounts";
export const OAUTH_ACCOUNTS_ENV = "OMB_OAUTH_ACCOUNTS";
const MAX_ACCOUNTS = 40;
const ACCOUNT_ID = /^(google|microsoft):[A-Za-z0-9._-]{1,200}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

const text = (value, max, min = 1) =>
  typeof value === "string" && value.length >= min && value.length <= max;

function account(id, value) {
  if (!ACCOUNT_ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const provider = id.slice(0, id.indexOf(":"));
  if (value.provider !== provider) return null;
  if (!text(value.email, 320, 3) || !text(value.subject, 200) || !text(value.refreshToken, 8192)) return null;
  if (value.name !== undefined && !text(value.name, 200, 0)) return null;
  if (value.tenant !== undefined && !text(value.tenant, 100)) return null;
  if (!Array.isArray(value.scopes) || value.scopes.length > 64 || !value.scopes.every((scope) => text(scope, 300, 0))) return null;
  if (!Number.isSafeInteger(value.addedAt) || value.addedAt < 0) return null;
  if (value.status !== undefined && value.status !== "reauth") return null;
  return {
    provider,
    email: value.email,
    ...(value.name !== undefined ? { name: value.name } : {}),
    subject: value.subject,
    ...(value.tenant !== undefined ? { tenant: value.tenant } : {}),
    refreshToken: value.refreshToken,
    scopes: [...value.scopes],
    addedAt: value.addedAt,
    ...(value.status ? { status: value.status } : {}),
  };
}

/** Well-formed accounts only; anything else is dropped. */
export function sanitizeOAuthAccounts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_ACCOUNTS) return null;
  const out = {};
  for (const [id, value] of entries) {
    const clean = account(id, value);
    if (!clean) return null;
    out[id] = clean;
  }
  return out;
}

export function decodeOAuthAccountsSaveRequest(rawMessage) {
  const message = rawMessage?.data ?? rawMessage;
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  if (message.type !== "openmausbot:oauth-accounts-save") return null;
  if (typeof message.requestId !== "string" || !REQUEST_ID.test(message.requestId)) return null;
  const accounts = sanitizeOAuthAccounts(message.accounts);
  return accounts ? { requestId: message.requestId, accounts } : null;
}

export function oauthAccountsSaveResult(requestId, ok, error) {
  const result = { type: "openmausbot:oauth-accounts-save-result", requestId, ok: ok === true };
  if (!result.ok && typeof error === "string" && error.trim()) result.error = error.trim().slice(0, 180);
  return result;
}

/** The credential document with the account map replaced; an empty map
 * removes the key. Every other key is carried over untouched. */
export function withOAuthAccounts(credentials, accounts) {
  const next = { ...credentials };
  if (Object.keys(accounts).length) next[OAUTH_ACCOUNTS_CREDENTIAL_KEY] = accounts;
  else delete next[OAUTH_ACCOUNTS_CREDENTIAL_KEY];
  return next;
}

export function oauthAccountsEnvironment(credentials) {
  const accounts = sanitizeOAuthAccounts(credentials?.[OAUTH_ACCOUNTS_CREDENTIAL_KEY]);
  return accounts && Object.keys(accounts).length ? { [OAUTH_ACCOUNTS_ENV]: JSON.stringify(accounts) } : {};
}
