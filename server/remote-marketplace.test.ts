import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { json, readBody } from "./harness/http.ts";
import { createRemoteMarketplaceRoutes } from "./routes/remote-marketplace.ts";
import { dispatchRoutes } from "./routes/table.ts";

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve)))); });
async function harness() {
  let config: Record<string, unknown> = { example: { command: "example", args: ["private-argument"], env: { PRIVATE: "not-for-phone" }, enabled: false } };
  let claude = false;
  let blocked = false;
  const route = createRemoteMarketplaceRoutes({
    current: () => config, persist: next => { config = next; }, listing: () => ({}),
    policyRefusal: () => blocked ? "Not allowed by organization" : undefined,
    lock: () => true, unlock: () => {},
    fromBot: req => req.headers.authorization === "Bearer bot",
    claudeEnabled: () => claude, setClaudeEnabled: enabled => { claude = enabled; },
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!await dispatchRoutes([route], { req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: req.headers["x-client"] ? ["client"] : ["admin", "client"] }, json, readBody })) json(res, 404, {});
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/marketplace`;
  return { request: (path: string, body?: unknown, headers = {}) => fetch(base + path, { method: body ? "PATCH" : "GET", headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    config: () => config, block: () => { blocked = true; } };
}
it("lists the shared catalog and only names/on-off state, with owner-only access", async () => {
  const h = await harness();
  const data = await (await h.request("/catalog")).json() as { claude: unknown[]; servers: unknown[] };
  expect(data.claude).toContainEqual(expect.objectContaining({ id: "slack" }));
  expect(data.servers).toEqual([{ name: "example", enabled: false }]);
  expect(JSON.stringify(data)).not.toMatch(/private-argument|not-for-phone/);
  expect((await h.request("/catalog", undefined, { "x-client": "yes" })).status).toBe(403);
  expect((await h.request("/catalog", undefined, { authorization: "Bearer bot" })).status).toBe(403);
});
it("changes only the requested boolean, rejects arbitrary config, and preserves organization policy", async () => {
  const h = await harness();
  expect(await (await h.request("/preferences", { claudeEnabled: true })).json()).toMatchObject({ claudeEnabled: true });
  expect((await h.request("/preferences", { claudeEnabled: true, apiKey: "not-accepted" })).status).toBe(400);
  expect((await h.request("/servers/example", { enabled: true, command: "other" })).status).toBe(400);
  expect((await h.request("/servers/example", { enabled: true })).status).toBe(200);
  expect(h.config().example).toMatchObject({ enabled: true, command: "example", env: { PRIVATE: "not-for-phone" } });
  h.block();
  expect((await h.request("/servers/example", { enabled: true })).status).toBe(403);
  expect((await h.request("/servers/example", { enabled: false })).status).toBe(200);
});
