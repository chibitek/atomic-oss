// A live Artificial Analysis fetch on a newer Intelligence Index (v5 from
// 2026-10-27 scores every model lower than v4.3.2, the scale the bands and
// the bundled baseline use) is put back on the baseline's scale before it is
// banded. The "v5" rows here are the bundled baseline's own rows put through
// a linear rescale, so every expectation is checked against real rows.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { AA_BASELINE } from "./aa-baseline.ts";
import { MIN_SCALE_PAIRS, aaScale, onBaselineScale } from "./aa-scale.ts";
import { AA_CACHE_FILE, writeAaCache } from "./cache.ts";
import { createModelLevels } from "./index.ts";
import type { AaSnapshot } from "./types.ts";

// v5 ~= 1.25 * v4.3.2 - 20: Sonnet 5.5's high effort 46.8 -> 38.5.
const toV5 = (score: number) => Math.round((1.25 * score - 20) * 10) / 10;
const v5: AaSnapshot = { fetchedAt: "2026-11-20T00:00:00.000Z", rows: AA_BASELINE.rows.map((row) => ({ ...row, intelligence: toV5(row.intelligence) })) };
const quiet = { log: () => {}, apiKey: () => undefined };
const offline = async () => { throw new Error("offline"); };

describe("aaScale", () => {
  it("fits a rescaled fetch back onto the baseline's scale", () => {
    const scale = aaScale(v5.rows, AA_BASELINE.rows)!;
    expect(scale.pairs).toBe(AA_BASELINE.rows.length);
    expect(scale.slope).toBeCloseTo(0.8, 1);
    expect(scale.intercept).toBeCloseTo(16, 0);
    const back = onBaselineScale(v5, scale).rows;
    for (const [index, row] of AA_BASELINE.rows.entries()) expect(Math.abs(back[index]!.intelligence - row.intelligence)).toBeLessThanOrEqual(0.2);
  });

  it("leaves a fetch on the same scale exactly as it is", () => {
    const same = { ...AA_BASELINE, rows: AA_BASELINE.rows.map((row, index) => ({ ...row, intelligence: row.intelligence + (index % 2 ? 0.4 : -0.4) })) };
    expect(aaScale(same.rows, AA_BASELINE.rows)).toBeNull();
    expect(onBaselineScale(same, null)).toBe(same);
  });

  it("does not guess from too few shared rows", () => {
    expect(aaScale(v5.rows.slice(0, MIN_SCALE_PAIRS - 1), AA_BASELINE.rows)).toBeNull();
  });

  it("matches by slug when Artificial Analysis issues a new id", () => {
    const renamed = v5.rows.map((row) => ({ ...row, id: `new-${row.id}` }));
    expect(aaScale(renamed, AA_BASELINE.rows)?.pairs).toBe(AA_BASELINE.rows.length);
  });
});

describe("model levels with a fetch on a newer index", () => {
  it("grades the same classes as the baseline and says the scores were converted", () => {
    const baselineOnly = createModelLevels({ dataDir: mkdtempSync(join(tmpdir(), "aa-scale-")), ...quiet, fetch: offline }).report();
    const dir = mkdtempSync(join(tmpdir(), "aa-scale-"));
    writeAaCache(join(dir, AA_CACHE_FILE), v5, new Date("2026-11-20T00:00:00Z"));
    const report = createModelLevels({ dataDir: dir, ...quiet, fetch: offline }).report();
    expect(report.artificialAnalysis.origin).toBe("cache");
    expect(report.artificialAnalysis.scale).toMatchObject({ pairs: AA_BASELINE.rows.length });
    const graded = report.models.filter((model) => model.modelClass.source === "artificial-analysis");
    expect(graded.length).toBeGreaterThan(10);
    for (const model of graded) {
      expect(model.modelClass.modelClass, model.id).toBe(baselineOnly.models.find((entry) => entry.id === model.id)!.modelClass.modelClass);
    }
  });

  it("without the conversion the same rows would grade frontier models a class low", () => {
    const dir = mkdtempSync(join(tmpdir(), "aa-scale-"));
    writeAaCache(join(dir, AA_CACHE_FILE), v5, new Date("2026-11-20T00:00:00Z"));
    const unscaled = createModelLevels({ dataDir: dir, ...quiet, fetch: offline, aaBaseline: null }).report();
    const opus = unscaled.models.find((model) => model.id === "claude-opus-5")!;
    expect(opus.modelClass).toMatchObject({ source: "artificial-analysis" });
    expect(opus.modelClass.modelClass).not.toBe("Plata");
  });
});
