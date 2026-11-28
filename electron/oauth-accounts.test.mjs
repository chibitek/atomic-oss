import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CHIBITEK_OAUTH_CLIENTS, chibitekOAuthClientEnv } from "./chibitek-defaults.mjs";
import {
  OAUTH_ACCOUNTS_ENV,
  decodeOAuthAccountsSaveRequest,
  oauthAccountsEnvironment,
  oauthAccountsSaveResult,
  withOAuthAccounts,
} from "./oauth-accounts.mjs";
import { createSecureCredentialState } from "./secure-credential-state.mjs";

const account = { provider: "google", email: "a@b.co", subject: "1", refreshToken: "1//refresh", scopes: ["openid"], addedAt: 1 };

describe("connected account persistence", () => {
  it("accepts only a well-formed save request from the server", () => {
    expect(decodeOAuthAccountsSaveRequest({ data: { type: "openmausbot:oauth-accounts-save", requestId: "r1", accounts: { "google:1": account } } }))
      .toEqual({ requestId: "r1", accounts: { "google:1": account } });
    for (const accounts of [
      { "google:1": { ...account, provider: "microsoft" } },
      { "google:1": { ...account, extra: "x", refreshToken: "" } },
      { "bad id": account },
      { "google:1": { ...account, scopes: "openid" } },
      Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`google:${i}`, account])),
    ]) {
      expect(decodeOAuthAccountsSaveRequest({ type: "openmausbot:oauth-accounts-save", requestId: "r1", accounts })).toBeNull();
    }
    expect(decodeOAuthAccountsSaveRequest({ type: "openmausbot:oauth-accounts-save", requestId: "../x", accounts: {} })).toBeNull();
    expect(decodeOAuthAccountsSaveRequest({ type: "something-else" })).toBeNull();
  });

  it("drops unknown fields rather than storing them", () => {
    const decoded = decodeOAuthAccountsSaveRequest({ type: "openmausbot:oauth-accounts-save", requestId: "r", accounts: { "google:1": { ...account, status: "reauth" } } });
    expect(decoded.accounts["google:1"]).toEqual({ ...account, status: "reauth" });
  });

  it("replaces only the oauthAccounts key through the serialized credential writer", async () => {
    const persisted = [];
    const state = createSecureCredentialState({ mistralApiKey: "ak_keep", phoneSecretIdentity: { keyId: "k" } }, async (doc) => { persisted.push(doc); });
    await state.update((credentials) => withOAuthAccounts(credentials, { "google:1": account }));
    expect(state.read()).toEqual({ mistralApiKey: "ak_keep", phoneSecretIdentity: { keyId: "k" }, oauthAccounts: { "google:1": account } });
    await state.update((credentials) => withOAuthAccounts(credentials, {}));
    expect(state.read()).toEqual({ mistralApiKey: "ak_keep", phoneSecretIdentity: { keyId: "k" } });
    expect(persisted).toHaveLength(2);
  });

  it("passes the stored map to the server in one variable, and nothing when empty", () => {
    expect(oauthAccountsEnvironment({})).toEqual({});
    expect(oauthAccountsEnvironment({ oauthAccounts: { "google:1": account } })).toEqual({ [OAUTH_ACCOUNTS_ENV]: JSON.stringify({ "google:1": account }) });
  });

  it("answers with a bounded result", () => {
    expect(oauthAccountsSaveResult("r1", true)).toEqual({ type: "openmausbot:oauth-accounts-save-result", requestId: "r1", ok: true });
    expect(oauthAccountsSaveResult("r1", false, "x".repeat(500)).error).toHaveLength(180);
  });
});

describe("shipped OAuth clients", () => {
  it("ships the registered client ids and never a Google secret in source", () => {
    expect(CHIBITEK_OAUTH_CLIENTS.ATOMIC_MICROSOFT_OAUTH_CLIENT_ID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(CHIBITEK_OAUTH_CLIENTS.ATOMIC_GOOGLE_OAUTH_CLIENT_ID).toMatch(/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
    expect(readFileSync(new URL("./chibitek-defaults.mjs", import.meta.url), "utf8")).not.toMatch(/GOCSPX-/);
  });

  it("passes a filled default unless the environment already names one", () => {
    const defaults = { ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "shipped", ATOMIC_MICROSOFT_OAUTH_CLIENT_ID: "" };
    expect(chibitekOAuthClientEnv({}, defaults)).toEqual({ ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "shipped" });
    expect(chibitekOAuthClientEnv({ ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "override" }, defaults)).toEqual({});
  });
});
