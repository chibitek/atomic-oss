// /api/model-levels over a real HTTP server: the classes graded from the
// bundled baselines with the network unavailable, "Refresh now" against a
// mocked Artificial Analysis and LMArena, overrides and bands, and a bot's
// capability token refused. The Artificial Analysis key never appears in a
// response.
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { AA_MODELS_URL } from "../model-levels/artificial-analysis.ts";
import type { FetchLike } from "../model-levels/fetch.ts";
import { createModelLevels, type ModelLevelsReport } from "../model-levels/index.ts";
import { createModelLevelsRoutes } from "./model-levels.ts";
import { PASS, dispatchRoutes } from "./table.ts";

const KEY = "aa-route-test-key-0123456789";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });

async function serve(options: { key?: string; fetch?: FetchLike } = {}): Promise<{ base: string; fetches: string[] }> {
  const fetches: string[] = [];
  const levels = createModelLevels({
    dataDir: mkdtempSync(join(tmpdir(), "model-levels-api-")),
    log: () => {},
    sleep: async () => {},
    apiKey: () => options.key,
    fetch: async (url, init) => {
      fetches.push(url);
      if (!options.fetch) throw new Error("offline");
      return options.fetch(url, init);
    },
  });
  const routes = [createModelLevelsRoutes({ levels, fromBot: (req) => req.headers.authorization === "Bearer bot-token" })];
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
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, fetches };
}

const send = (base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });

describe("/api/model-levels", () => {
  it("returns every model's class with its source, the sources' dates and both attributions", async () => {
    const { base, fetches } = await serve();
    const response = await fetch(`${base}/api/model-levels`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json() as ModelLevelsReport;
    expect(Object.keys(body.classes)).toEqual(["Mezcal", "Plata", "Reposado", "Añejo"]);
    // Strongest first. gpt-6.2-astra and claude-fable-5-2 are newer than the bundled rows: they take
    // their family's class (source "inherited") and go just ahead of the version they replace.
    expect(body.classes.Mezcal).toEqual(["claude-opus-5-5", "gpt-6.2-astra", "gpt-6-astra", "claude-fable-5-2", "claude-fable-5-1"]);
    expect(body.bands).toEqual({ Mezcal: 50, Plata: 44, Reposado: 38, custom: false });
    expect(body.artificialAnalysis).toMatchObject({ url: AA_MODELS_URL, keyConfigured: false, origin: "baseline" });
    expect(body.sources).toHaveLength(10);
    for (const source of body.sources) expect(source.origin).toBe("baseline");
    expect(body.attribution.artificialAnalysis).toContain("https://artificialanalysis.ai/");
    expect(body.attribution.lmarena).toContain("CC BY 4.0");
    expect(body.refreshEveryDays).toBe(7);
    const opus = body.models.find((m) => m.id === "claude-opus-5-5")!;
    expect(opus.runs).toContainEqual({ driverKind: "claudeAgent", model: "claude-opus-5-5" });
    expect(opus.modelClass).toMatchObject({ modelClass: "Mezcal", source: "baseline", baselineOf: "artificial-analysis", sourceDate: "2026-09-25" });
    expect(opus.modelClass.variants.filter((variant) => variant.used).map((variant) => variant.effort)).toEqual(["high", "medium"]);
    expect(body.lastRefresh).toBeNull();
    // Reading classes never reaches for the network.
    expect(fetches).toEqual([]);
  });

  it("never reports the Artificial Analysis key", async () => {
    const { base } = await serve({ key: KEY });
    const text = await (await fetch(`${base}/api/model-levels`)).text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text).artificialAnalysis.keyConfigured).toBe(true);
  });

  it("refreshes now: fetches Artificial Analysis and LMArena and regrades", async () => {
    const lmarena = reply({ num_rows_total: 1, rows: [{ row: { model_name: "Claude Sonnet 5 (High)", score: 1, category: "overall", leaderboard_publish_date: "2026-09-26" } }] });
    const aa = reply({ status: 200, data: [
      { id: "sonnet-high", name: "Claude Sonnet 5 (Adaptive Reasoning, High Effort)", slug: "claude-sonnet-5-high", model_creator: { name: "Anthropic" },
        evaluations: { artificial_analysis_intelligence_index: 51 }, pricing: { price_1m_blended_3_to_1: 6 }, median_output_tokens_per_second: 70 },
    ] });
    const headers: Array<Record<string, string> | undefined> = [];
    const { base, fetches } = await serve({ key: KEY, fetch: async (url, init) => {
      if (url.includes("model-rankings.json")) return reply({}, 404);
      if (url.startsWith(AA_MODELS_URL)) headers.push(init?.headers);
      return url.startsWith(AA_MODELS_URL) ? aa : lmarena;
    } });
    const response = await send(base, "POST", "/api/model-levels/refresh");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(KEY);
    const body = JSON.parse(text) as ModelLevelsReport;
    expect(body.lastRefresh).toMatchObject({ ok: true, errors: [] });
    expect(body.lastRefresh!.updated).toContain("artificial-analysis");
    expect(fetches[0]).toContain("model-rankings.json");
    expect(fetches[1]).toBe(`${AA_MODELS_URL}?page=1`);
    expect(headers).toEqual([{ accept: "application/json", "x-api-key": KEY }]);
    expect(body.artificialAnalysis.origin).toBe("live");
    expect(body.models.find((m) => m.id === "claude-sonnet-5")!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "artificial-analysis", score: 51 });
    expect(body.classes.Mezcal).toContain("claude-sonnet-5");
    expect(await (await send(base, "GET", "/api/model-levels/refresh")).status).toBe(405);
  });

  it("sets and removes a class override, and edits the bands", async () => {
    const { base } = await serve();
    const set = await send(base, "PUT", `/api/model-levels/overrides/${encodeURIComponent("ollama::qwen3.8:27b")}`, { modelClass: "Reposado" });
    expect(set.status).toBe(200);
    const withLocal = await set.json() as ModelLevelsReport;
    expect(withLocal.models.find((m) => m.id === "ollama::qwen3.8:27b")!.modelClass).toMatchObject({ modelClass: "Reposado", source: "override" });
    const sonnet = await (await send(base, "PUT", "/api/model-levels/overrides/claude-sonnet-5", { modelClass: "Plata" })).json() as ModelLevelsReport;
    expect(sonnet.models.find((m) => m.id === "claude-sonnet-5")!.modelClass).toMatchObject({ modelClass: "Plata", source: "override",
      scored: { modelClass: "Añejo", source: "baseline" } });
    const cleared = await (await send(base, "PUT", "/api/model-levels/overrides/claude-sonnet-5", { modelClass: null })).json() as ModelLevelsReport;
    expect(cleared.models.find((m) => m.id === "claude-sonnet-5")!.modelClass.source).toBe("baseline");
    expect((await send(base, "PUT", "/api/model-levels/overrides/claude-sonnet-5", { modelClass: "Gold" })).status).toBe(400);
    expect((await send(base, "PUT", "/api/model-levels/overrides/claude-sonnet-5", { modelClass: "Plata", extra: 1 })).status).toBe(400);

    const bands = await (await send(base, "PUT", "/api/model-levels/bands", { bands: { Mezcal: 52, Plata: 46, Reposado: 40 } })).json() as ModelLevelsReport;
    expect(bands.bands).toEqual({ Mezcal: 52, Plata: 46, Reposado: 40, custom: true });
    expect(bands.classes.Mezcal).toEqual(["claude-opus-5-5"]);
    expect((await send(base, "PUT", "/api/model-levels/bands", { bands: { Mezcal: 40, Plata: 46, Reposado: 38 } })).status).toBe(400);
    const reset = await (await send(base, "PUT", "/api/model-levels/bands", { bands: null })).json() as ModelLevelsReport;
    expect(reset.bands.custom).toBe(false);
  });

  it("refuses changes from a bot's capability token", async () => {
    const { base, fetches } = await serve({ key: KEY });
    const bot = { authorization: "Bearer bot-token" };
    expect((await send(base, "POST", "/api/model-levels/refresh", undefined, bot)).status).toBe(403);
    expect((await send(base, "PUT", "/api/model-levels/overrides/claude-sonnet-5", { modelClass: "Mezcal" }, bot)).status).toBe(403);
    expect((await send(base, "PUT", "/api/model-levels/bands", { bands: null }, bot)).status).toBe(403);
    expect((await send(base, "GET", "/api/model-levels", undefined, bot)).status).toBe(200);
    expect(fetches).toEqual([]);
  });

  it("is read-only at its root and leaves other paths to the next handler", async () => {
    const { base } = await serve();
    expect((await fetch(`${base}/api/model-levels`, { method: "POST" })).status).toBe(405);
    expect(await (await fetch(`${base}/api/model-levels/extra`)).json()).toEqual({ from: "inline routes" });
    const handler = createModelLevelsRoutes({ levels: { report: () => { throw new Error("not called"); } } });
    expect(await handler({ path: "/api/other", method: "GET" } as Parameters<typeof handler>[0])).toBe(PASS);
  });
});
