// Adding from the Marketplace: only Atomic's featured official servers, each
// through the pinned OAuth bridge; anything else is refused. The HTTP route is
// driven end to end. No request leaves the process.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { MCP_FEATURED, MCP_FEATURED_CATEGORIES } from "../shared/mcp-featured.ts";
import { json, readBody } from "./harness/http.ts";
import { MCP_REMOTE_PACKAGE, planFeaturedAdd } from "./mcp-featured-add.ts";
import { createMcpMarketplaceRoutes, type McpMarketplaceRouteDeps } from "./routes/mcp-marketplace.ts";
import { dispatchRoutes } from "./routes/table.ts";

describe("add mapping", () => {
  it("picks a free name and maps a featured service to its official URL through the bridge", () => {
    const taken = new Set(["github", "github-2"]);
    const github = MCP_FEATURED.find((item) => item.id === "github")!;
    expect(planFeaturedAdd(github, (name) => taken.has(name))).toEqual({
      name: "github-3", entry: { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, "https://api.githubcopilot.com/mcp/"], env: {} },
    });
  });

  it("pins the same bridge release as the desktop defaults", () => {
    const defaults = readFileSync(new URL("../electron/chibitek-defaults.mjs", import.meta.url), "utf8");
    expect(defaults).toContain(`MCP_REMOTE_PACKAGE = "${MCP_REMOTE_PACKAGE}"`);
  });
});

describe("featured list", () => {
  it("has unique ids, https URLs and a bundled icon for each", () => {
    expect(new Set(MCP_FEATURED.map((item) => item.id)).size).toBe(MCP_FEATURED.length);
    for (const item of MCP_FEATURED) {
      expect(item.url).toMatch(/^https:\/\//);
      expect(readFileSync(new URL(`../public/mcp-icons/${item.id}.svg`, import.meta.url), "utf8")).toMatch(/^<svg /);
    }
  });

  it("puts every server in a known category with an English label", () => {
    const en = JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8")) as Record<string, string>;
    for (const category of MCP_FEATURED_CATEGORIES) expect(en[`mcpMarket.category.${category}`]).toBeTruthy();
    for (const item of MCP_FEATURED) {
      expect(MCP_FEATURED_CATEGORIES).toContain(item.category);
      expect(["http", "sse"]).toContain(item.transport);
      expect(item.description).not.toMatch(/—/);
    }
    expect(MCP_FEATURED.filter((item) => item.category === "msp").map((item) => item.id)).toContain("pax8");
    expect(MCP_FEATURED.filter((item) => item.category === "security").map((item) => item.id)).toContain("huntress");
  });

  it("features Higgsfield as a design server over streamable HTTP", () => {
    expect(MCP_FEATURED.find((item) => item.id === "higgsfield")).toMatchObject({
      name: "Higgsfield", category: "design", url: "https://mcp.higgsfield.ai/mcp", transport: "http",
    });
  });

  it("lists only vendors' own servers: Zapier is the one broker allowed", () => {
    const hosts = MCP_FEATURED.map((item) => new URL(item.url).hostname);
    for (const broker of ["composio", "pipedream", "make.com", "n8n", "smithery", "mcpbundles", "truto"]) {
      expect(hosts.some((host) => host.includes(broker))).toBe(false);
    }
    expect(MCP_FEATURED.find((item) => item.id === "zapier")?.url).toBe("https://mcp.zapier.com/api/v1/connect");
    // allowlisted clients only, or a client app registered first: never featured
    expect(hosts.some((host) => /figma|googleapis|svc\.cloud\.microsoft|slack|zoom\.us|(^|\.)box\.com$|xero/.test(host))).toBe(false);
  });
});

describe("marketplace routes", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });

  async function serve(threatScan?: McpMarketplaceRouteDeps["threatScan"]) {
    let config: Record<string, unknown> = {};
    let busy = false;
    const routes = [createMcpMarketplaceRoutes({
      threatScan,
      current: () => config,
      persist: (next) => { config = next; },
      policyRefusal: () => undefined,
      listing: () => ({ servers: Object.keys(config) }),
      lock: () => (busy ? false : (busy = true)),
      unlock: () => { busy = false; },
      fromBot: (req) => req.headers.authorization === "Bearer bot-token",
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
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, config: () => config };
  }

  const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/mcp/registry/add`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("adds a featured server switched off, and refuses anything else", async () => {
    const { base, config } = await serve();
    const featured = await post(base, { id: "featured:linear" });
    expect(featured.status).toBe(201);
    expect(await featured.json()).toMatchObject({ added: "linear", oauth: true });
    expect(config().linear).toMatchObject({ enabled: false, command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, "https://mcp.linear.app/mcp"] });

    // without a registry client wired, a registry server, or a featured id
    // that does not exist (registry adds are covered in mcp-public-registry.test.ts)
    for (const id of ["com.caribooks/quickbooks", "io.github.acme/files", "featured:nope"]) {
      const refused = await post(base, { id, values: { TOKEN: "t" } });
      expect(refused.status).toBe(404);
    }
    expect(await (await post(base, { id: "featured:nope" })).json()).toMatchObject({
      error: expect.stringContaining("not in the featured list"),
    });
    expect(Object.keys(config())).toEqual(["linear"]);
    // the open registry listing is gone
    expect((await fetch(`${base}/api/mcp/registry?search=quickbooks`)).status).toBe(404);
  });

  it("adds GitHub after 20 saved servers without removing any", async () => {
    const { base, config } = await serve();
    for (let i = 0; i < 20; i++) expect((await post(base, { id: "featured:linear" })).status).toBe(201);
    const existing = { ...config() };
    expect((await post(base, { id: "featured:github" })).status).toBe(201);
    expect(Object.keys(config())).toHaveLength(21);
    expect(config()).toMatchObject(existing);
    expect(config().github).toMatchObject({ enabled: false });
  });

  it("stops an add the threat scan blocks and adds it only when overridden", async () => {
    const verdict = { verdict: "block", target: "x", findings: [] } as never;
    const { base, config } = await serve(async () => verdict);
    const blocked = await post(base, { id: "featured:linear" });
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({ code: "threat_block" });
    expect(config()).toEqual({});
    expect((await post(base, { id: "featured:linear", overrideThreatScan: true })).status).toBe(201);
  });

  it("refuses bots", async () => {
    const { base } = await serve();
    expect((await post(base, { id: "featured:github" }, { authorization: "Bearer bot-token" })).status).toBe(403);
  });
});
