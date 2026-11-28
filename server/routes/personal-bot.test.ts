// POST /api/personal-bot/share-to-chibi over a real HTTP server: only the
// Private Bot's owner can share one of its conversations with Chibi; a bot,
// a connected assistant, an Administrator who is not the owner and an MDM
// that turned the Private Bot off are refused before anything is copied.
// Nothing a bot is shown (the agents catalog, the atomic MCP server) can
// reach it.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { availableTools, deferredTools, type CatalogProfile } from "../drivers/agents-catalog.ts";
import { json, readBody } from "../harness/http.ts";
import { ASSISTANT_ALLOW, assistantAllowed, requiredScope, type RequestAuth } from "../request-auth.ts";
import type { SessionRecord } from "../sessions.ts";
import { createPersonalBotRoutes, type PersonalBotRouteDeps, type RouteOutcome, type SharedToChibi } from "./personal-bot.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const ADMIN: RequestAuth = {
  kind: "session", via: "bearer", scopes: ["admin", "client"],
  session: { id: "s1", label: "Administrator's laptop", email: "administrator@example.test", scopes: ["admin", "client"] } as unknown as SessionRecord,
};
const SHARED: SharedToChibi = { botId: "chibi", threadId: "chibi-thread", title: "Shared from Sunny: Trip" };

async function serve(options: { auth?: RequestAuth; owner?: boolean; allowed?: boolean; chibiLinkAllowed?: boolean; outcome?: RouteOutcome<SharedToChibi> } = {}) {
  const share = vi.fn((_threadId: string, _by: unknown) => options.outcome ?? { ok: true as const, value: SHARED });
  let chibiLink = true;
  const setChibiLink = vi.fn(async (on: boolean) => { chibiLink = on; });
  const deps: PersonalBotRouteDeps = {
    view: () => ({ allowed: options.allowed ?? true, managed: false, botId: "sunny", useLocalModels: false, readWorkMemory: true,
      chibiLink, chibiLinkAllowed: options.chibiLinkAllowed ?? true, chibiLinkManaged: options.chibiLinkAllowed === false, personalAccounts: 1 }),
    refreshPolicy: async () => {},
    create: async () => ({ ok: false, status: 500, error: "unused" }),
    privateOwner: () => options.owner ?? true,
    shareToChibi: share,
    setUseLocalModels: async () => {},
    setReadWorkMemory: async () => {},
    setChibiLink,
    owners: async () => [],
    setOwner: async () => ({ ok: true, value: [] }),
    connections: () => ({ mcpServers: [], accounts: [] }),
    setConnection: () => ({ ok: true, value: { mcpServers: [], accounts: [] } }),
    payPerUse: { keepGoing: () => false, useLocal: async () => false, pause: () => false, resume: () => {} },
    disabled: () => false,
    fromBot: (req) => req.headers.authorization === "Bearer bot-capability",
  };
  const routes = [createPersonalBotRoutes(deps)];
  const auth = options.auth ?? OWNER;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (body: unknown, headers: Record<string, string> = {}, method: "POST" | "PUT" = "POST") => {
    const res = await fetch(`${base}/api/personal-bot/share-to-chibi`, {
      method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  const settings = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api/personal-bot/settings`, {
      method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  return { send, share, settings, setChibiLink };
}

describe("PUT /api/personal-bot/settings { chibiLink }", () => {
  it("lets the owner turn the Private Bot and Chibi link off and on again", async () => {
    const { settings, setChibiLink } = await serve();
    const off = await settings({ chibiLink: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ chibiLink: false, chibiLinkAllowed: true });
    const on = await settings({ chibiLink: true });
    expect(on.body).toMatchObject({ chibiLink: true });
    expect(setChibiLink.mock.calls.map((call) => call[0])).toEqual([false, true]);
  });

  it("refuses anyone but the owner, a bot, a value that is not true or false, and turning it on against MDM", async () => {
    const notOwner = await serve({ auth: ADMIN, owner: false });
    expect((await notOwner.settings({ chibiLink: false })).status).toBe(403);
    const bot = await serve();
    expect((await bot.settings({ chibiLink: false }, { authorization: "Bearer bot-capability" })).status).toBe(403);
    expect((await bot.settings({ chibiLink: "yes" })).status).toBe(400);
    expect(bot.setChibiLink).not.toHaveBeenCalled();
    const managed = await serve({ chibiLinkAllowed: false });
    const refused = await managed.settings({ chibiLink: true });
    expect(refused).toEqual({ status: 403, body: { error: "Your organization keeps your Private Bot and Chibi apart on this Mac." } });
    expect(managed.setChibiLink).not.toHaveBeenCalled();
    // Turning it off is always the person's to do.
    expect((await managed.settings({ chibiLink: false })).status).toBe(200);
    expect(notOwner.setChibiLink).not.toHaveBeenCalled();
  });
});

describe("POST /api/personal-bot/share-to-chibi", () => {
  it("shares one conversation for the owner and says where Chibi's copy is", async () => {
    const { send, share } = await serve();
    expect(await send({ threadId: "private-thread" })).toEqual({ status: 201, body: SHARED });
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0]![0]).toBe("private-thread");
  });

  it("refuses an Administrator who is not the owner, a bot, and an MDM that turned the Private Bot off, without copying", async () => {
    const notOwner = await serve({ auth: ADMIN, owner: false });
    expect((await notOwner.send({ threadId: "private-thread" })).status).toBe(403);
    expect(notOwner.share).not.toHaveBeenCalled();

    const fromBot = await serve();
    const bot = await fromBot.send({ threadId: "private-thread" }, { authorization: "Bearer bot-capability" });
    expect(bot.status).toBe(403);
    expect(fromBot.share).not.toHaveBeenCalled();

    const disabled = await serve({ allowed: false });
    expect(await disabled.send({ threadId: "private-thread" })).toEqual({ status: 403, body: { error: "Your organization has turned off the Private Bot on this Mac." } });
    expect(disabled.share).not.toHaveBeenCalled();
  });

  it("checks the request and passes on the server's refusal", async () => {
    const { send, share } = await serve({ outcome: { ok: false, status: 404, error: "That conversation is not in your Private Bot." } });
    expect((await send({})).status).toBe(400);
    expect((await send({ threadId: "../etc" })).status).toBe(400);
    expect((await send({ threadId: "private-thread" }, {}, "PUT")).status).toBe(405);
    expect(share).not.toHaveBeenCalled();
    expect(await send({ threadId: "company-thread" })).toEqual({ status: 404, body: { error: "That conversation is not in your Private Bot." } });
  });

  it("is out of reach of a client session and a connected assistant", () => {
    expect(requiredScope("POST", "/api/personal-bot/share-to-chibi")).toBe("admin");
    expect(assistantAllowed("POST", "/api/personal-bot/share-to-chibi", { allowCreate: true })).toBe(false);
    expect(ASSISTANT_ALLOW.some((rule) => rule.path.test("/api/personal-bot/share-to-chibi"))).toBe(false);
  });

  it("gives no bot a tool for it: the agents catalog and the atomic MCP server never name it", () => {
    const base: CatalogProfile = { externalRuntime: false, coordinating: false, ownThreadCreation: true, skillAuthoring: true, sharedComputers: true, threatScan: true, botId: "bot" };
    const profiles: CatalogProfile[] = [base, { ...base, coordinating: true }, { ...base, externalRuntime: true }];
    const catalog = JSON.stringify(profiles.flatMap((profile) => [...availableTools(profile), ...deferredTools(profile)]));
    expect(catalog).not.toMatch(/share[\s_-]*(to|with)[\s_-]*chibi|personal-bot|private[\s_-]*bot/i);
    const sources = ["../drivers/agents-call.ts", "../drivers/agents-client.ts", "../../scripts/mcp-server.ts"]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"));
    for (const source of sources) expect(source).not.toMatch(/share-to-chibi|\/api\/personal-bot/);
  });
});
