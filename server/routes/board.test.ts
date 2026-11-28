import { describe, expect, it } from "vitest";

import { createBoardRoutes } from "./board.ts";
import { PASS } from "./table.ts";

function ctx(path: string, method = "GET") {
  const out: { status?: number; body?: unknown } = {};
  return {
    out,
    c: { req: {}, res: {}, path, method, json: (_res: unknown, status: number, body: unknown) => { out.status = status; out.body = body; } } as never,
  };
}

describe("board route", () => {
  const snapshot = { source: "nexus", seats: [], decisions: [], missing: [], fetchedAt: "x" } as const;

  it("passes other paths and serves the snapshot", async () => {
    const route = createBoardRoutes({ read: async () => ({ ...snapshot, seats: [], decisions: [], missing: [] }) });
    expect(await route(ctx("/api/other").c)).toBe(PASS);
    const { c, out } = ctx("/api/board");
    await route(c);
    expect(out.status).toBe(200);
  });

  it("refuses bots and reports Nexus errors", async () => {
    const bot = createBoardRoutes({ read: async () => { throw new Error("no"); }, fromBot: () => true });
    const a = ctx("/api/board");
    await bot(a.c);
    expect(a.out.status).toBe(403);
    const down = createBoardRoutes({ read: async () => { throw new Error("Nexus is not connected"); } });
    const b = ctx("/api/board");
    await down(b.c);
    expect(b.out).toEqual({ status: 503, body: { error: "Nexus is not connected" } });
  });
});
