// Erick, 2026-12-23: the strongest model leads its class, a class does not
// move when an account is connected, and Artificial Analysis is read from the
// endpoint that replaced the one retired on 2026-11-04.
import { describe, expect, it } from "vitest";

import { AA_BASELINE } from "./aa-baseline.ts";
import { aaScale, incomparableIndex } from "./aa-scale.ts";
import { AA_MODELS_URL, fetchArtificialAnalysis } from "./artificial-analysis.ts";
import { byClass, classifyModels, matchAaRows, type LmarenaInput } from "./classes.ts";
import type { FetchLike } from "./fetch.ts";
import { gradeCapabilities } from "./grade.ts";
import type { AaRow, Capability, CapabilityGrade, CatalogModel, LeaderboardRow } from "./types.ts";

const model = (id: string): CatalogModel => ({ id, label: id, aa: [id], leaderboard: [id], runs: [{ driverKind: "fake", model: id }] });
const aaRow = (name: string, intelligence: number, extra: Partial<AaRow> = {}): AaRow =>
  ({ id: `id-${name}`, name, slug: name, creator: "t", releaseDate: null, intelligence, pricePer1M: 1, tokensPerSecond: 50, ...extra });
const none: CapabilityGrade = { modelClass: "Añejo", basis: "default" };
const lmarena = (percentiles: Record<string, number>): LmarenaInput => ({
  date: "2026-12-22",
  capabilities: new Map(Object.entries(percentiles).map(([id, percentile]) => [id,
    { agent: { modelClass: "Añejo", basis: "score", percentile }, tools: none, coding: none, search: none, writing: none } as Record<Capability, CapabilityGrade>])),
});
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });

describe("the order inside a class", () => {
  it("puts the strongest model first, whatever it costs", () => {
    const catalog = [model("cheap"), model("strong")];
    const aa = { match: matchAaRows([aaRow("cheap", 51, { costPerTask: 0.1 }), aaRow("strong", 62, { costPerTask: 30 })], catalog), date: "2026-12-23" };
    expect(byClass(classifyModels({ catalog, aa, overrides: { classes: {} } })).Mezcal).toEqual(["strong", "cheap"]);
  });

  it("puts a top model with no price ahead of weaker priced ones", () => {
    const catalog = [model("fable-5.2"), model("older"), model("old")];
    const aaBaseline = { match: matchAaRows([aaRow("older", 52), aaRow("old", 51)], catalog), date: "2026-09-25" };
    const graded = classifyModels({ catalog, aaBaseline, lmarena: lmarena({ "fable-5.2": 0.94, older: 0.83, old: 0.8 }), overrides: { classes: {} } });
    expect(byClass(graded).Mezcal).toEqual(["fable-5.2", "older", "old"]);
  });

  it("compares scored, percentile-only and overridden models on one scale", () => {
    const catalog = [model("a"), model("b"), model("c"), model("moved")];
    const aa = { match: matchAaRows([aaRow("a", 60), aaRow("b", 52), aaRow("moved", 41)], catalog), date: "2026-12-23" };
    const graded = classifyModels({ catalog, aa, lmarena: lmarena({ c: 0.99 }), overrides: { classes: { moved: "Mezcal" } } });
    const order = byClass(graded).Mezcal;
    expect(order.at(-1)).toBe("moved");
    expect(order.indexOf("c")).toBeLessThan(order.indexOf("b"));
  });
});

describe("a class does not depend on the accounts connected", () => {
  it("measures percentiles against the bundled catalog only", () => {
    const row = (name: string, score: number): LeaderboardRow => ({ name, organization: "t", score, lower: score, upper: score, rank: 0 });
    const base = ["a", "b", "c", "d", "e"].map(model);
    const board = (ids: string[]) => new Map(ids.map((id, index) => [id, new Map([["lmarena:agent", row(id, index)]])]));
    const before = gradeCapabilities(base, board(["a", "b", "c", "d", "e"]));
    const offered = ["w", "x", "y", "z"].map(model);
    const scores = board(["a", "b", "c", "d", "e"]);
    for (const [index, entry] of offered.entries()) scores.set(entry.id, new Map([["lmarena:agent", row(entry.id, 10 + index)]]));
    const after = gradeCapabilities([...base, ...offered], scores, new Set(base.map((entry) => entry.id)));
    for (const { id } of base) expect(after.get(id)!.agent.percentile).toBe(before.get(id)!.agent.percentile);
    expect(after.get("z")!.agent.modelClass).toBe("Mezcal");
  });
});

describe("Artificial Analysis after 2026-11-04", () => {
  const item = (id: string, name: string, score: number) => ({
    id, name, slug: "s", model_creator: { name: "Z.ai" }, release_date: "2026-12-01",
    evaluations: { artificial_analysis_intelligence_index: score },
    artificial_analysis_intelligence_index_cost: { total_cost: 3495.62, cost_per_task: { total_cost: 5.01 } },
    pricing: { price_1m_input_tokens: 1.4, price_1m_output_tokens: 4.4 },
    performance_v3: { mean_output_tokens_per_second: 62 },
  });

  it("reads every page of the free models endpoint, with prices, speed and cost", async () => {
    const seen: string[] = [];
    const fetch: FetchLike = async (url) => {
      seen.push(url);
      return url.endsWith("page=1")
        ? reply({ data: [item("1", "GLM-5.3 (Max)", 32)], pagination: { page: 1, total_pages: 2, has_more: true } })
        : reply({ data: [item("2", "Claude Fable 5.2 (High)", 60)], pagination: { page: 2, total_pages: 2, has_more: false } });
    };
    const { rows } = await fetchArtificialAnalysis("k", { fetch });
    expect(AA_MODELS_URL).toBe("https://artificialanalysis.ai/api/v2/language/models/free");
    expect(seen).toEqual([`${AA_MODELS_URL}?page=1`, `${AA_MODELS_URL}?page=2`]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "GLM-5.3 (Max)", creator: "Z.ai", intelligence: 32, pricePer1M: 2.15, tokensPerSecond: 62, costPerTask: 5.01 });
  });

  it("says the endpoint is gone when it is", async () => {
    await expect(fetchArtificialAnalysis("k", { fetch: async () => reply({}, 410) })).rejects.toThrow("the endpoint was retired");
  });

  it("puts a newer index on the baseline's scale by name when ids and slugs changed", () => {
    const renamed = AA_BASELINE.rows.map((row) => ({ ...row, id: `n-${row.id}`, slug: `n-${row.slug}`, intelligence: row.intelligence * 1.25 - 20 }));
    expect(aaScale(renamed, AA_BASELINE.rows)?.pairs).toBeGreaterThan(50);
  });

  it("refuses a newer index it cannot put on the baseline's scale", () => {
    const fetched = { fetchedAt: "2026-12-23T00:00:00.000Z", indexVersion: "5.1", rows: AA_BASELINE.rows.slice(0, 3) };
    expect(incomparableIndex(fetched, AA_BASELINE.rows)).toContain("Intelligence Index 5.1 shares only 3 models");
    expect(incomparableIndex({ ...fetched, rows: AA_BASELINE.rows }, AA_BASELINE.rows)).toBeUndefined();
    expect(incomparableIndex({ ...fetched, indexVersion: "4.3.2" }, AA_BASELINE.rows)).toBeUndefined();
  });
});
