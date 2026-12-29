// Chibitek rankings: the weekly Perplexity report as a class source.
// Parsing and validation, the cache round-trip, the source chain (rankings
// beat Artificial Analysis, a person's override beats the rankings), and
// rank-first ordering within a class. Nothing here touches the network.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { CHIBITEK_RANKINGS_CACHE, fetchRankings, parseRankings, readRankingsCache, writeRankingsCache } from "./chibitek-rankings.ts";
import { byClass, classifyModels, compareWithinClass } from "./classes.ts";
import type { CatalogModel, ModelClassGrade } from "./types.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "chibitek-rankings-"));
const model = (id: string): CatalogModel => ({ id, label: id, leaderboard: [id], runs: [{ driverKind: "fake", model: id }] });
const catalog = [model("claude-opus-5.5"), model("gpt-6-astra"), model("claude-haiku-5.5")];
const doc = {
  week: "2026-10-30",
  models: [
    { id: "claude-haiku-5.5", class: "Mezcal", rank: 1 },
    { id: "claude-opus-5.5", class: "Mezcal", rank: 2 },
    { id: "gpt-6-astra", class: "Plata", rank: 1 },
  ],
};
const input = (rankings: unknown) => ({
  catalog,
  ...(rankings ? { rankings: parseRankings(rankings, catalog, "2026-10-25T00:00:00.000Z")!.rankings } : {}),
  overrides: { classes: {} },
});

describe("parseRankings", () => {
  it("resolves ids through the catalog's names and keeps class, rank and week", () => {
    const parsed = parseRankings(doc, catalog, "2026-10-25T00:00:00.000Z");
    expect(parsed?.rankings.week).toBe("2026-10-30");
    expect(parsed?.rankings.rows).toHaveLength(3);
    expect(parsed?.rankings.rows[0]).toMatchObject({ catalogId: "claude-haiku-5.5", modelClass: "Mezcal", rank: 1 });
  });
  it("keeps an optional harnesses block and leaves it out when there is none", () => {
    expect(parseRankings(doc, catalog, "x")?.rankings).not.toHaveProperty("harnesses");
    expect(parseRankings({ ...doc, harnesses: { grokAgent: 1, ollamaCloud: 0.4, codex: 7 } }, catalog, "x")?.rankings.harnesses)
      .toEqual({ grokAgent: 1, ollamaCloud: 0.4 });
  });
  it("rejects a document with no usable rows whole, and names unknown ids", () => {
    expect(parseRankings({ week: "2026-10-30", models: [] }, catalog, "x")).toBeNull();
    expect(parseRankings({ week: "30/10/2026", models: doc.models }, catalog, "x")).toBeNull();
    expect(parseRankings("nope", catalog, "x")).toBeNull();
    const parsed = parseRankings({ week: "2026-10-30", models: [...doc.models, { id: "grok-9", class: "Mezcal", rank: 1 }] }, catalog, "x");
    expect(parsed?.unknown).toEqual(["grok-9"]);
    expect(parsed?.rankings.rows).toHaveLength(3);
  });
  it("round-trips through the cache", () => {
    const path = join(tempDir(), CHIBITEK_RANKINGS_CACHE);
    writeRankingsCache(path, doc, new Date("2026-10-25T12:00:00.000Z"));
    expect(readRankingsCache(path, catalog)?.rows).toHaveLength(3);
    writeFileSync(path, "garbage");
    expect(readRankingsCache(path, catalog)).toBeNull();
  });
});

describe("classifyModels with rankings", () => {
  it("gives the report's class and rank, and beats the data sources", () => {
    const graded = classifyModels(input(doc));
    const haiku = graded.find((entry) => entry.id === "claude-haiku-5.5")!;
    expect(haiku.modelClass).toMatchObject({ modelClass: "Mezcal", source: "chibitek-rankings", sourceDate: "2026-10-30", rank: 1 });
    expect(graded.find((entry) => entry.id === "gpt-6-astra")!.modelClass.modelClass).toBe("Plata");
  });
  it("a person's override still wins", () => {
    const graded = classifyModels({ ...input(doc), overrides: { classes: { "claude-haiku-5.5": "Añejo" } } });
    expect(graded.find((entry) => entry.id === "claude-haiku-5.5")!.modelClass).toMatchObject({ modelClass: "Añejo", source: "override" });
  });
  it("puts a newer version of a ranked model right after the ranked ones", () => {
    const graded = classifyModels({ ...input(doc), catalog: [...catalog, model("claude-opus-5.6"), model("other-1")], overrides: { classes: { "other-1": "Mezcal" } } });
    expect(graded.find((entry) => entry.id === "claude-opus-5.6")!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "inherited" });
    expect(byClass(graded).Mezcal).toEqual(["claude-haiku-5.5", "claude-opus-5.5", "claude-opus-5.6", "other-1"]);
  });
  it("rank orders the class ahead of cost", () => {
    const cheap: ModelClassGrade = { modelClass: "Mezcal", source: "artificial-analysis", costPerTask: 0.01, variants: [] };
    const ranked: ModelClassGrade = { modelClass: "Mezcal", source: "chibitek-rankings", rank: 2, costPerTask: 9, variants: [] };
    expect(compareWithinClass(ranked, cheap)).toBeLessThan(0);
    expect(byClass(classifyModels(input(doc))).Mezcal).toEqual(["claude-haiku-5.5", "claude-opus-5.5"]);
  });
});

describe("fetchRankings", () => {
  const reply = (status: number, body: unknown) => async () =>
    ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  it("reads Supabase Storage's missing-object 400 as not published (HTTP 404)", async () => {
    const fetch = reply(400, { statusCode: "404", error: "not_found", message: "Object not found", code: "NoSuchKey" });
    await expect(fetchRankings({ fetch })).rejects.toThrow(/HTTP 404$/);
  });
  it("keeps any other 400 as a real error", async () => {
    await expect(fetchRankings({ fetch: reply(400, { code: "InvalidJWT" }) })).rejects.toThrow(/HTTP 400$/);
  });
  it("returns the document on success", async () => {
    await expect(fetchRankings({ fetch: reply(200, doc) })).resolves.toEqual(doc);
  });
});
