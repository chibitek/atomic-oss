import { describe, expect, it, vi } from "vitest";

import type { ImportOfferState } from "../nexus-memory/import-offer.ts";
import { createNexusMemoryRoutes } from "./nexus-memory.ts";

function call(route: ReturnType<typeof createNexusMemoryRoutes>, path: string, method: string, body?: unknown) {
  const out: { status?: number; body?: unknown } = {};
  const c = {
    req: { headers: {} },
    res: { setHeader: () => {} },
    url: new URL(`http://x${path}`),
    path,
    method,
    json: (_res: unknown, status: number, payload: unknown) => { out.status = status; out.body = payload; },
    readBody: async () => body,
  } as never;
  return route(c).then(() => out);
}

const base = {
  status: () => ({ locked: false }),
  refreshPolicy: async () => {},
  save: () => {},
  flush: async () => 0,
  items: async () => ({ memories: [], files: [] }),
  forget: async () => {},
};

describe("import-offer routes", () => {
  const state: ImportOfferState = { status: "signIn", reason: "signed_out" };
  const answer = vi.fn(async () => ({ ok: true as const }));
  const route = createNexusMemoryRoutes({ ...base, importOffer: { check: async () => state, answer } });

  it("reads what to show", async () => {
    expect(await call(route, "/api/nexus-memory/import-offer", "GET")).toEqual({ status: 200, body: state });
  });

  it("takes only import or decline", async () => {
    expect((await call(route, "/api/nexus-memory/import-offer", "POST", { answer: "maybe" })).status).toBe(400);
    expect((await call(route, "/api/nexus-memory/import-offer", "POST", null)).status).toBe(400);
    expect(answer).not.toHaveBeenCalled();
    expect((await call(route, "/api/nexus-memory/import-offer", "POST", { answer: "decline" })).status).toBe(200);
    expect(answer).toHaveBeenCalledWith("decline");
    expect((await call(route, "/api/nexus-memory/import-offer", "DELETE")).status).toBe(405);
  });

  it("is 404 without the offer, and refused to a bot", async () => {
    expect((await call(createNexusMemoryRoutes(base), "/api/nexus-memory/import-offer", "GET")).status).toBe(404);
    const botRoute = createNexusMemoryRoutes({ ...base, fromBot: () => true, importOffer: { check: async () => state, answer } });
    expect((await call(botRoute, "/api/nexus-memory/import-offer", "POST", { answer: "import" })).status).toBe(403);
  });
});
