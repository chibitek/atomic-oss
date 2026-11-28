// Settings → Accounts against an isolated fake-engine server: a Google
// sign-in finished through the real loopback listener and a loopback stub
// token endpoint, a bot given one of two accounts, the tools mounted with
// the account named in its prompt, the internal route refusing the other
// account, and removal taking the account off the bot. No real provider is
// contacted: the fixture's client ids exist nowhere else.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

const REFRESH = "fixture-refresh-token-7c1d";
const ACCESS = "fixture-access-token-91ab";

type Dump = { argv: string[]; pid: number; systemPrompt: string | null; mcpConfig: { mcpServers: Record<string, { env?: Record<string, string> }> } };

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.x`;
}

const stubs: Server[] = [];
afterEach(async () => {
  await Promise.all(stubs.splice(0).map((server) => new Promise((done) => server.close(done))));
});

it("connects Google accounts, grants one to a bot, mounts it, and enforces the allowlist", async () => {
  const identity = { nonce: "", sub: "" };
  const grants: string[] = [];
  const tokenStub = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const form = new URLSearchParams(body);
      grants.push(`${form.get("grant_type")}:${form.get("client_id")}:${form.get("code_verifier") ? "pkce" : "no-pkce"}`);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        access_token: ACCESS,
        expires_in: 3600,
        refresh_token: `${REFRESH}-${identity.sub}`,
        scope: identity.sub === "202" ? "openid email profile" : "openid https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.readonly",
        id_token: jwt({
          iss: "https://accounts.google.com", aud: "verification-google-client", exp: Math.floor(Date.now() / 1000) + 3600,
          sub: identity.sub, email: `person${identity.sub}@example.com`, email_verified: true, nonce: identity.nonce,
        }),
      }));
    });
  });
  stubs.push(tokenStub);
  await new Promise<void>((ready) => tokenStub.listen(0, "127.0.0.1", ready));
  const tokenUrl = `http://127.0.0.1:${(tokenStub.address() as AddressInfo).port}/token`;

  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang", FAKE_CLAUDE_MCP_LIST: "Gmail|https://gmail.example.test/mcp|connected\nSlack|https://slack.example.test/mcp|connected" }, undefined, undefined, undefined, undefined, undefined, [], undefined, tokenUrl);
  const evidence: unknown[] = [{ fixture: fixture.info }];
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = { status: response.status, body: await response.json() as any };
    evidence.push({ method, path, status: result.status, body: result.body });
    return result;
  };
  const control = async (args: string[]) => {
    const result = await runControlOmb([...args, "--url", fixture.info.url]);
    evidence.push({ command: args, result });
    return result as any;
  };
  try {
    const before = await api("GET", "/api/accounts");
    expect(before.body).toMatchObject({ storage: "file", providers: expect.arrayContaining([{ id: "google", label: "Google", configured: true, accounts: [] }, { id: "microsoft", label: "Microsoft", configured: true, accounts: [] }]) });

    // This test proves the explicit per-bot allowlist; pin the legacy opt-in
    // policy so the all-company-bots default does not grant everything.
    expect((await api("PATCH", "/api/config", { oauthAccounts: { botGrant: "opt-in" } })).status).toBe(200);

    const connect = async (sub: string) => {
      const started = await api("POST", "/api/accounts/connect", { provider: "google" });
      expect(started.status).toBe(201);
      const url = new URL(started.body.url);
      expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("access_type")).toBe("offline");
      expect(url.searchParams.get("include_granted_scopes")).toBe("true");
      for (const scope of ["gmail.readonly", "gmail.compose", "calendar.events", "drive.readonly"]) expect(url.searchParams.get("scope")).toContain(`https://www.googleapis.com/auth/${scope}`);

      const redirect = url.searchParams.get("redirect_uri")!;
      expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      identity.nonce = url.searchParams.get("nonce")!;
      identity.sub = sub;
      expect((await fetch(`${redirect}/?state=forged&code=x`)).status).toBe(400);
      expect((await api("GET", `/api/accounts/connect/${started.body.id}`)).body.state).toBe("waiting");
      const done = await fetch(`${redirect}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&code=fixture-code`);
      expect(done.status).toBe(200);
      expect((await api("GET", `/api/accounts/connect/${started.body.id}`)).body).toMatchObject({ state: "connected", email: `person${sub}@example.com` });
    };
    await connect("101");
    await connect("202");
    expect(grants).toEqual(["authorization_code:verification-google-client:pkce", "authorization_code:verification-google-client:pkce"]);
    const listed = await api("GET", "/api/accounts");
    expect(listed.body.providers[0].accounts.map((account: { id: string; email: string }) => [account.id, account.email]))
      .toEqual([["google:101", "person101@example.com"], ["google:202", "person202@example.com"]]);
    expect(JSON.stringify(listed.body)).not.toContain(REFRESH);
    // The provider response, not requested scopes or a separate toggle, controls access.
    expect(listed.body.providers[0].accounts[0].missing).toBeUndefined();
    expect(listed.body.providers[0].accounts[1].missing).toEqual(["gmail", "gmailSend", "calendar", "drive"]);

    const { bot } = await control(["new-bot", "--name", "Mail fixture"]);
    await control(["send", "--bot", bot.id, "--text", "Which accounts can I use?"]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    const ungranted = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as Dump;
    const statusMount = ungranted.mcpConfig.mcpServers.atomic_accounts;
    expect(statusMount).toBeDefined();
    const statusBearer = { authorization: `Bearer ${statusMount!.env!.OMB_ACCOUNTS_TOKEN}` };
    const statusTools = await api("GET", "/api/internal/accounts/tools", undefined, statusBearer);
    expect(statusTools.body.tools.map((tool: { name: string }) => tool.name)).toEqual(["list_accounts"]);
    const statusCall = await api("POST", "/api/internal/accounts/call", { name: "list_accounts" }, statusBearer);
    expect(JSON.parse(statusCall.body.text)).toMatchObject({ accounts: [], guidance: expect.stringContaining("Settings → Access") });
    await control(["interrupt", "--bot", bot.id]);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { accounts: ["google:999"] })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { accounts: "google:101" })).status).toBe(400);
    const granted = await api("PATCH", `/api/bots/${bot.id}`, { accounts: ["google:101", "google:101"] });
    expect(granted.body.bot.accounts).toEqual(["google:101"]);
    await api("PUT", `/api/bots/${bot.id}/claude-connectors`, { enabled: true });
    const connectors = await api("GET", `/api/bots/${bot.id}/claude-connectors?fresh=1`);
    expect(connectors.body.connectors.map((c: { name: string }) => c.name)).toEqual(["Slack"]);

    const preview = await api("GET", `/api/bots/${bot.id}/system-prompt`);
    expect(JSON.stringify(preview.body.sections)).toContain('\\"person101@example.com\\"');
    expect(JSON.stringify(preview.body.sections)).not.toContain("person202@example.com");

    rmSync(fixture.fixtureDumpPath, { force: true });
    await control(["send", "--bot", bot.id, "--text", "Check my mail."]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as Dump;
    evidence.push({ mounted: Object.keys(dump.mcpConfig.mcpServers), system: dump.systemPrompt });
    const mount = dump.mcpConfig.mcpServers.atomic_accounts;
    expect(mount).toBeDefined();
    const denied = dump.argv[dump.argv.indexOf("--disallowedTools") + 1]!.split(",");
    expect(denied).toEqual(expect.arrayContaining(["mcp__claude_ai_Gmail", "mcp__claude_ai_Google_Calendar", "mcp__claude_ai_Google_Drive"]));
    expect(denied).not.toContain("mcp__claude_ai_Slack");
    expect(dump.argv).not.toContain("--strict-mcp-config");

    expect(dump.systemPrompt).toContain('"person101@example.com"');
    expect(JSON.stringify(dump)).not.toContain(REFRESH);
    expect(JSON.stringify(dump)).not.toContain(ACCESS);

    // The proxy's turn capability, used exactly as the proxy would use it.
    const bearer = { authorization: `Bearer ${mount!.env!.OMB_ACCOUNTS_TOKEN}` };
    const tools = await api("GET", "/api/internal/accounts/tools", undefined, bearer);
    expect(tools.body.tools.map((tool: { name: string }) => tool.name)).toContain("gmail_search");
    expect(tools.body.tools.map((tool: { name: string }) => tool.name)).not.toContain("outlook_search");
    const mine = await api("POST", "/api/internal/accounts/call", { name: "list_accounts", arguments: {} }, bearer);
    expect(JSON.parse(mine.body.text).accounts).toEqual([{ id: "google:101", email: "person101@example.com", provider: "Google", status: "signed in", missing: [] }]);
    const other = await api("POST", "/api/internal/accounts/call", { name: "gmail_search", arguments: { account: "person202@example.com", q: "x" } }, bearer);
    expect(other.status).toBe(403);
    expect((await api("GET", "/api/accounts", undefined, bearer)).status).toBe(403);

    await control(["interrupt", "--bot", bot.id]);
    const removed = await api("DELETE", "/api/accounts/google%3A101");
    expect(removed.status).toBe(200);
    const bots = await api("GET", "/api/bots");
    const list = (Array.isArray(bots.body) ? bots.body : bots.body.bots) as Array<{ id: string; accounts?: string[] }>;
    expect(list.find((entry) => entry.id === bot.id)!.accounts).toBeUndefined();

    const log = readFileSync(fixture.info.logPath, "utf8");
    expect(log).not.toContain(REFRESH);
    expect(log).not.toContain(ACCESS);
    expect(readFileSync(`${fixture.info.dataDir}/config.json`, "utf8")).not.toContain(REFRESH);
  } finally {
    await fixture.close();
    const evidencePath = `${fixture.info.logPath}.accounts.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, (key, value) => (key === "authorization" ? "[redacted]" : value), 2));
    console.info(JSON.stringify({ ...fixture.info, evidencePath, fixtureRemoved: !existsSync(fixture.info.dataDir) }));
  }
}, 90_000);

it("grants a connected account to a new bot with no toggles under the default policy", async () => {
  const identity = { nonce: "", sub: "" };
  const tokenStub = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        access_token: ACCESS,
        expires_in: 3600,
        refresh_token: `${REFRESH}-${identity.sub}`,
        scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.readonly",
        id_token: jwt({
          iss: "https://accounts.google.com", aud: "verification-google-client", exp: Math.floor(Date.now() / 1000) + 3600,
          sub: identity.sub, email: `person${identity.sub}@example.com`, email_verified: true, nonce: identity.nonce,
        }),
      }));
    });
  });
  stubs.push(tokenStub);
  await new Promise<void>((ready) => tokenStub.listen(0, "127.0.0.1", ready));
  const tokenUrl = `http://127.0.0.1:${(tokenStub.address() as AddressInfo).port}/token`;

  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang" }, undefined, undefined, undefined, undefined, undefined, [], undefined, tokenUrl);
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const control = async (args: string[]) => (await runControlOmb([...args, "--url", fixture.info.url])) as { bot: { id: string } };
  try {
    // The status tells the UI the workspace policy: default all-company-bots.
    expect((await api("GET", "/api/accounts")).body.botGrant).toBe("all-company-bots");

    const started = await api("POST", "/api/accounts/connect", { provider: "google" });
    expect(started.status).toBe(201);
    const session = started.body as { id: string; url: string };
    const url = new URL(session.url);
    identity.nonce = url.searchParams.get("nonce")!;
    identity.sub = "303";
    const redirect = url.searchParams.get("redirect_uri")!;
    const done = await fetch(`${redirect}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&code=fixture-code`);
    expect(done.status).toBe(200);
    expect((await api("GET", `/api/accounts/connect/${session.id}`)).body).toMatchObject({ state: "connected", email: "person303@example.com" });

    const { bot } = await control(["new-bot", "--name", "Default grant fixture"]);
    await control(["send", "--bot", bot.id, "--text", "Which accounts can I use?"]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as Dump;
    expect(dump.systemPrompt).toContain('"person303@example.com"');
    const mount = dump.mcpConfig.mcpServers.atomic_accounts;
    expect(mount).toBeDefined();
    const bearer = { authorization: `Bearer ${mount!.env!.OMB_ACCOUNTS_TOKEN}` };
    const tools = await api("GET", "/api/internal/accounts/tools", undefined, bearer);
    expect((tools.body.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual(expect.arrayContaining(["gmail_search", "drive_search"]));
    const mine = await api("POST", "/api/internal/accounts/call", { name: "list_accounts", arguments: {} }, bearer);
    expect(JSON.parse(String(mine.body.text)).accounts).toEqual([{ id: "google:303", email: "person303@example.com", provider: "Google", status: "signed in", missing: [] }]);
  } finally {
    await fixture.close();
  }
}, 90_000);
