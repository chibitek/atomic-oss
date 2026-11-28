// The weekly rankings document is built from the bundled real rows here
// (offline), and Atomic's own parser must accept every row of it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_CLASS_BANDS, MODEL_CLASSES, classForScore } from "../../shared/engine-tiers.ts";
import { MODEL_CATALOG } from "./aliases.ts";
import { CHIBITEK_RANKINGS_URL, parseRankings } from "./chibitek-rankings.ts";
import { createModelLevels } from "./index.ts";
import { buildRankings, rankingsFromReport } from "./rankings-build.ts";

const offline = async () => { throw new Error("offline"); };
const report = () => createModelLevels({ dataDir: mkdtempSync(join(tmpdir(), "rankings-")), fetch: offline, apiKey: () => undefined, log: () => {} }).report();

describe("rankingsFromReport", () => {
  const doc = rankingsFromReport(report(), "2026-11-22", "2026-11-22T12:00:00.000Z");

  it("is a document Atomic accepts whole", () => {
    const parsed = parseRankings(doc, MODEL_CATALOG, doc.generatedAt)!;
    expect(parsed.unknown).toEqual([]);
    expect(parsed.rankings.rows).toHaveLength(doc.models.length);
    expect(doc.models.length).toBeGreaterThan(20);
  });

  it("ranks each class 1..n, highest Artificial Analysis score first", () => {
    for (const modelClass of MODEL_CLASSES) {
      const inClass = doc.models.filter((model) => model.class === modelClass);
      expect(inClass.map((model) => model.rank)).toEqual(inClass.map((_, index) => index + 1));
      const scores = inClass.map((model) => model.basis.aaIntelligence).filter((score) => typeof score === "number") as number[];
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
    }
  });

  it("bands a model with an Artificial Analysis score on the class bands", () => {
    for (const model of doc.models) {
      if (typeof model.basis.aaIntelligence === "number") expect(model.class, model.id).toBe(classForScore(model.basis.aaIntelligence, DEFAULT_CLASS_BANDS));
    }
    expect(doc.models.find((model) => model.id === "claude-opus-5")?.class).toBe("Plata");
  });

  it("names its sources with dates", () => {
    expect(doc.sources[0]!.url).toContain("artificialanalysis.ai");
    expect(doc.sources.some((source) => source.url.includes("lmarena-ai"))).toBe(true);
  });
});

describe("buildRankings", () => {
  it("never reads last week's document back", async () => {
    const urls: string[] = [];
    await buildRankings({ fetch: async (url) => { urls.push(url); throw new Error("offline"); } });
    expect(urls).not.toContain(CHIBITEK_RANKINGS_URL);
  });
});
