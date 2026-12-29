// /api/accounts over a real HTTP server: status without tokens, connect for
// a configured provider only, a bot's capability refused, and removal taking
// the account off every bot.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { OAuthAccountVault, StoredOAuthAccounts } from "../oauth-account-vault.ts";
import { OAuthAccounts } from "../oauth-accounts.ts";
import type { AccountsStatus } from "../../shared/oauth-providers.ts";
import { appleProviderStatus, withAppleFamily, type AppleFamily } from "../apple-data.ts";
import { createAccountRoutes } from "./accounts.ts";
import { dispatchRoutes } from "./table.ts";

class MemoryVault implements OAuthAccountVault {
  readonly kind = "file" as const;
  data: StoredOAuthAccounts;
  constructor(data: StoredOAuthAccounts) {
    this.data = data;
  }
  load() {
    return structuredClone(this.data);
  }
  async save(accounts: StoredOAuthAccounts) {
    this.data = structuredClone(accounts);
  }
}

const servers: Server[] = [];
const managers: OAuthAccounts[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) manager.close();
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

type AppleDeps = NonNullable<Parameters<typeof createAccountRoutes>[0]["apple"]>;

async function serve(botGrant: "opt-in" | "all-company-bots" = "all-company-bots", apple?: AppleDeps) {
  const vault = new MemoryVault({
    "google:1": { provider: "google", email: "work@example.com", subject: "1", refreshToken: "1//secret-refresh", scopes: [], addedAt: 1_700_000_000_000 },
  });
  const accounts = new OAuthAccounts({ vault, clients: { google: { clientId: "gid", clientSecret: "gsecret" } }, env: {} });
  managers.push(accounts);
  const removed: string[] = [];
  const routes = [createAccountRoutes({
    accounts,
    removedFromBots: (id) => { removed.push(id); },
    grantPolicy: () => botGrant,
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    ...(apple ? { apple } : {}),
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { send, vault, removed };
}

describe("/api/accounts", () => {
  it("lists providers and accounts without any token", async () => {
    const { send } = await serve();
    const response = await send("GET", "/api/accounts");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      storage: "file",
      botGrant: "all-company-bots",
      providers: [
        { id: "google", label: "Google", configured: true, accounts: [{ id: "google:1", provider: "google", email: "work@example.com", addedAt: 1_700_000_000_000, status: "ok", missing: ["gmail", "gmailSend", "calendar", "drive"] }] },
        { id: "microsoft", label: "Microsoft", configured: false, accounts: [] },
      ],
    });
    expect(text).not.toMatch(/secret/);
  });

  it("reports the workspace account-grant policy with the status", async () => {
    const { send } = await serve("opt-in");
    const status = (await (await send("GET", "/api/accounts")).json()) as { botGrant?: string };
    expect(status.botGrant).toBe("opt-in");
  });

  it("starts a sign-in only for a configured provider, and can cancel it", async () => {
    const { send } = await serve();
    expect((await send("POST", "/api/accounts/connect", { provider: "yahoo" })).status).toBe(400);
    const missing = await send("POST", "/api/accounts/connect", { provider: "microsoft" });
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ code: "not_configured", error: "Microsoft sign-in is not set up in this build yet." });

    const started = await send("POST", "/api/accounts/connect", { provider: "google" });
    expect(started.status).toBe(201);
    const session = await started.json() as { id: string; state: string; url: string };
    expect(session.state).toBe("waiting");
    const url = new URL(session.url);
    expect(url.searchParams.get("client_id")).toBe("gid");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    for (const scope of ["gmail.readonly", "gmail.compose", "calendar.events", "drive.readonly"]) {
      expect(url.searchParams.get("scope")).toContain(`https://www.googleapis.com/auth/${scope}`);
    }

    expect(session.url).not.toContain("gsecret");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(await (await send("GET", `/api/accounts/connect/${session.id}`)).json()).toMatchObject({ state: "waiting" });
    expect(await (await send("DELETE", `/api/accounts/connect/${session.id}`)).json()).toMatchObject({ state: "cancelled" });
    expect((await send("GET", "/api/accounts/connect/00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  it("turns on one Google family for a connected account, and validates the request", async () => {
    const { send } = await serve();
    expect((await send("POST", "/api/accounts/connect", { provider: "google", families: ["outlook"] })).status).toBe(400);
    expect((await send("POST", "/api/accounts/connect", { provider: "google", families: "drive" })).status).toBe(400);
    expect((await send("POST", "/api/accounts/connect", { provider: "google", accountId: "not an id" })).status).toBe(400);
    expect((await send("POST", "/api/accounts/connect", { provider: "google", families: ["drive"], accountId: "google:404" })).status).toBe(404);
    const started = await send("POST", "/api/accounts/connect", { provider: "google", families: ["drive"], accountId: "google:1" });
    expect(started.status).toBe(201);
    const session = await started.json() as { families: string[]; url: string };
    expect(session.families).toEqual(["drive"]);
    const url = new URL(session.url);
    expect(url.searchParams.get("scope")).toBe("openid email profile https://www.googleapis.com/auth/drive.readonly");
    expect(url.searchParams.get("login_hint")).toBe("work@example.com");
  });

  it("refuses a bot's capability token on every route", async () => {
    const { send } = await serve();
    for (const [method, path] of [["GET", "/api/accounts"], ["POST", "/api/accounts/connect"], ["DELETE", "/api/accounts/google%3A1"]] as const) {
      expect((await send(method, path, method === "POST" ? { provider: "google" } : undefined, { authorization: "Bearer bot-token" })).status).toBe(403);
    }
  });

  it("removes an account and takes it off every bot", async () => {
    const { send, vault, removed } = await serve();
    expect((await send("DELETE", "/api/accounts/not-an-id")).status).toBe(400);
    expect((await send("DELETE", "/api/accounts/google%3A999")).status).toBe(404);
    const response = await send("DELETE", "/api/accounts/google%3A1");
    expect(response.status).toBe(200);
    expect(vault.data).toEqual({});
    expect(removed).toEqual(["google:1"]);
  });

  it("turns on Apple families through macOS and forgets the Apple account", async () => {
    let record: { addedAt: number; families: AppleFamily[] } | null = null;
    const asked: string[] = [];
    const { send, removed } = await serve("all-company-bots", {
      status: () => appleProviderStatus(record, true),
      turnOn: async (family) => {
        asked.push(family);
        if (family === "appleContacts") return "macOS did not allow Atomic to read this.";
        record = withAppleFamily(record, family as AppleFamily, 1_700_000_000_000);
        return null;
      },
      remove: () => { const had = record !== null; record = null; return had; },
    });
    expect(((await (await send("GET", "/api/accounts")).json()) as AccountsStatus).providers.at(-1)).toEqual({ id: "apple", label: "Apple", configured: true, accounts: [] });
    expect((await send("POST", "/api/accounts/apple/families", { family: "gmail" })).status).toBe(400);
    const on = await send("POST", "/api/accounts/apple/families", { family: "appleCalendar" });
    expect(on.status).toBe(200);
    expect(((await on.json()) as AccountsStatus).providers.at(-1)!.accounts[0]).toMatchObject({ id: "apple:this-mac", provider: "apple", email: "iCloud on this Mac", missing: ["appleCalendarWrite", "appleReminders", "appleRemindersWrite", "appleContacts", "icloudDrive"] });
    const refused = await send("POST", "/api/accounts/apple/families", { family: "appleContacts" });
    expect(refused.status).toBe(409);
    expect(asked).toEqual(["appleCalendar", "appleContacts"]);
    expect((await send("POST", "/api/accounts/apple/families", { family: "appleCalendar" }, { authorization: "Bearer bot-token" })).status).toBe(403);
    expect((await send("DELETE", "/api/accounts/apple%3Athis-mac")).status).toBe(200);
    expect(removed).toEqual(["apple:this-mac"]);
    expect((await send("DELETE", "/api/accounts/apple%3Athis-mac")).status).toBe(404);
  });

  it("has no Apple endpoint where the helper is missing", async () => {
    const { send } = await serve();
    expect((await send("POST", "/api/accounts/apple/families", { family: "appleCalendar" })).status).toBe(404);
    expect((await send("DELETE", "/api/accounts/apple%3Athis-mac")).status).toBe(404);
  });
});
