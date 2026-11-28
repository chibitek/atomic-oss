// Pinned grid order: the stamp math, the request parser, and PUT
// /api/pins/order with a fake store, including what a viewer may not move.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "./harness/http.ts";
import { parsePinOrder, planPinOrder, reorderedPinStamps } from "./pin-order.ts";
import { requiredScope } from "./request-auth.ts";
import { createPinOrderRoutes, type PinOrderRouteDeps } from "./routes/pin-order.ts";
import { dispatchRoutes } from "./routes/table.ts";

describe("reorderedPinStamps", () => {
  it("hands the same stamps back out, sorted", () => {
    expect(reorderedPinStamps([{ pinnedAt: 30 }, { pinnedAt: 10 }, { pinnedAt: 20 }], 1_000)).toEqual([10, 20, 30]);
  });

  it("spreads missing and equal stamps and stays before now", () => {
    expect(reorderedPinStamps([{ pinnedAt: 5 }, {}, { pinnedAt: 5 }], 1_000)).toEqual([5, 6, 7]);
    expect(reorderedPinStamps([{}, {}], 1_000)).toEqual([999 - 1, 999]);
    expect(reorderedPinStamps([{ pinnedAt: 999 }, { pinnedAt: 999 }], 1_000)).toEqual([998, 999]);
  });
});

describe("parsePinOrder", () => {
  it("accepts kinds and ids and refuses anything else", () => {
    expect(parsePinOrder({ order: [{ kind: "bot", id: "a" }, { kind: "room", id: "r" }] })).toEqual([
      { kind: "bot", id: "a" }, { kind: "room", id: "r" },
    ]);
    expect(parsePinOrder({})).toHaveProperty("error");
    expect(parsePinOrder({ order: [{ kind: "thread", id: "x" }] })).toHaveProperty("error");
    expect(parsePinOrder({ order: [{ kind: "bot", id: "" }] })).toHaveProperty("error");
    expect(parsePinOrder({ order: [{ kind: "bot", id: "a" }, { kind: "bot", id: "a" }] })).toEqual({ error: "a pin is listed twice" });
    expect(parsePinOrder({ order: Array.from({ length: 501 }, (_, i) => ({ kind: "bot", id: `b${i}` })) })).toHaveProperty("error");
  });
});

describe("planPinOrder", () => {
  const pinned = [
    { kind: "bot" as const, id: "a", pinnedAt: 10 },
    { kind: "room" as const, id: "r", pinnedAt: 20 },
    { kind: "bot" as const, id: "b", pinnedAt: 30 },
  ];

  it("writes only the stamps that change", () => {
    expect(planPinOrder(pinned, [{ kind: "bot", id: "b" }, { kind: "room", id: "r" }, { kind: "bot", id: "a" }], 1_000)).toEqual({
      writes: [{ kind: "bot", id: "b", pinnedAt: 10 }, { kind: "bot", id: "a", pinnedAt: 30 }],
    });
  });

  it("refuses a pin it was not given, and a bot id named as a room", () => {
    expect(planPinOrder(pinned, [{ kind: "bot", id: "z" }], 1_000)).toEqual({ error: "no pinned bot z" });
    expect(planPinOrder(pinned, [{ kind: "room", id: "a" }], 1_000)).toEqual({ error: "no pinned room a" });
  });
});

type Bot = { id: string; pinned?: boolean; pinnedAt?: number; hidden?: boolean; personal?: boolean };
type Group = { id: string; pinned?: boolean; pinnedAt?: number; dm?: boolean };

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(bots: Bot[], groups: Group[], options: { restricted?: string[] } = {}) {
  const patches: string[] = [];
  const deps: PinOrderRouteDeps = {
    store: {
      bots, groups,
      patchBot: (id, patch) => { patches.push(`bot:${id}`); Object.assign(bots.find((bot) => bot.id === id)!, patch); },
      patchGroup: (id, patch) => { patches.push(`room:${id}`); Object.assign(groups.find((group) => group.id === id)!, patch); },
    },
    visible: () => ({ bot: (id) => !options.restricted?.includes(id), group: (id) => !options.restricted?.includes(id) }),
    personalHidden: (bot) => bot.personal === true,
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    now: () => 1_000,
  };
  const routes = [createPinOrderRoutes(deps)];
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
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const put = async (order: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/pins/order`, {
      method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ order }),
    });
    return { status: response.status, body: await response.json() as { error?: string; pins?: unknown[] } };
  };
  return { put, patches, base };
}

describe("PUT /api/pins/order", () => {
  it("reorders bots and rooms together and answers the new grid order", async () => {
    const bots: Bot[] = [{ id: "a", pinned: true, pinnedAt: 10 }, { id: "b", pinned: true, pinnedAt: 30 }, { id: "c" }];
    const groups: Group[] = [{ id: "r", pinned: true, pinnedAt: 20 }];
    const { put, patches } = await serve(bots, groups);
    const answer = await put([{ kind: "room", id: "r" }, { kind: "bot", id: "b" }, { kind: "bot", id: "a" }]);
    expect(answer.status).toBe(200);
    expect(answer.body.pins).toEqual([
      { kind: "room", id: "r", pinnedAt: 10 },
      { kind: "bot", id: "b", pinnedAt: 20 },
      { kind: "bot", id: "a", pinnedAt: 30 },
    ]);
    expect(patches).toEqual(["room:r", "bot:b", "bot:a"]);
    expect(bots.find((bot) => bot.id === "c")).not.toHaveProperty("pinnedAt");
  });

  it("refuses unpinned, hidden, Private-hidden, restricted and bot-to-bot pins as unknown", async () => {
    const bots: Bot[] = [
      { id: "a", pinned: true, pinnedAt: 10 }, { id: "free" }, { id: "gone", pinned: true, pinnedAt: 5, hidden: true },
      { id: "mine", pinned: true, pinnedAt: 6, personal: true }, { id: "secret", pinned: true, pinnedAt: 7 },
    ];
    const groups: Group[] = [{ id: "dm", pinned: true, pinnedAt: 8, dm: true }];
    const { put, patches } = await serve(bots, groups, { restricted: ["secret"] });
    for (const ref of [{ kind: "bot", id: "free" }, { kind: "bot", id: "gone" }, { kind: "bot", id: "mine" },
      { kind: "bot", id: "secret" }, { kind: "room", id: "dm" }, { kind: "bot", id: "nobody" }]) {
      const answer = await put([ref, { kind: "bot", id: "a" }]);
      expect(answer.status).toBe(400);
      expect(answer.body.error).toBe(`no pinned ${ref.kind} ${ref.id}`);
    }
    expect(patches).toEqual([]);
  });

  it("keeps pins the viewer cannot see where they were", async () => {
    const bots: Bot[] = [{ id: "a", pinned: true, pinnedAt: 10 }, { id: "secret", pinned: true, pinnedAt: 20 }, { id: "b", pinned: true, pinnedAt: 30 }];
    const { put } = await serve(bots, [], { restricted: ["secret"] });
    const answer = await put([{ kind: "bot", id: "b" }, { kind: "bot", id: "a" }]);
    expect(answer.body.pins).toEqual([{ kind: "bot", id: "b", pinnedAt: 10 }, { kind: "bot", id: "a", pinnedAt: 30 }]);
    expect(bots.find((bot) => bot.id === "secret")?.pinnedAt).toBe(20);
  });

  it("is client scope, like the pinned flag", () => {
    expect(requiredScope("PUT", "/api/pins/order")).toBe("client");
    expect(requiredScope("POST", "/api/pins/order")).toBe("admin");
  });

  it("refuses a bot's capability token, other methods and bad bodies", async () => {
    const { put, base } = await serve([{ id: "a", pinned: true, pinnedAt: 1 }], []);
    expect((await put([{ kind: "bot", id: "a" }], { authorization: "Bearer bot-token" })).status).toBe(403);
    expect((await fetch(`${base}/api/pins/order`)).status).toBe(405);
    expect((await put("nope")).status).toBe(400);
  });
});
