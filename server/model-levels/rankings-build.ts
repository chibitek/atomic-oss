// Builds the weekly Chibitek rankings document (chibitek-rankings.ts) from
// the same live public sources Atomic grades classes from, so the document
// is real data with its sources named inside it, never hand-typed numbers:
//   - Artificial Analysis Intelligence Index (live with a key, else the
//     bundled rows, dated), the class and the order inside the class;
//   - LMArena boards (Hugging Face datasets, fetched live, no key), for
//     models Artificial Analysis does not list.
// The weekly document itself is never read back while building (its URL is
// answered "not published" here), so a week never ranks from last week.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_CLASS_BANDS, MODEL_CLASSES, classForScore, type ModelClass } from "../../shared/engine-tiers.ts";
import { AA_ATTRIBUTION, AA_MODELS_URL } from "./artificial-analysis.ts";
import { CHIBITEK_RANKINGS_URL } from "./chibitek-rankings.ts";
import { scoreVariants } from "./classes.ts";
import type { FetchLike } from "./fetch.ts";
import { createModelLevels, type ModelLevelsReport } from "./index.ts";

export interface RankingsDocument {
  week: string;
  generatedAt: string;
  method: string;
  sources: Array<{ name: string; url: string; date: string | null; origin: string | null; rows: number }>;
  models: Array<{ id: string; label: string; class: ModelClass; rank: number; basis: Record<string, string | number> }>;
}

const GRADED = new Set(["artificial-analysis", "lmarena", "baseline"]);

/** A model's class: banded from its Artificial Analysis score (medium/high
 * rule, on the bands' scale) when it has one, the documented primary scorer;
 * else Atomic's own grade (LMArena). The order inside a class: that score,
 * highest first; then models only LMArena grades, by percentile. */
export function rankingsFromReport(report: ModelLevelsReport, week: string, generatedAt: string): RankingsDocument {
  type Row = { id: string; label: string; modelClass: ModelClass; aa?: number; percentile?: number; basis: Record<string, string | number> };
  const rows: Row[] = [];
  for (const model of report.models) {
    const grade = model.modelClass;
    if (model.overrideOnly || !GRADED.has(grade.source)) continue;
    const aa = grade.score ?? scoreVariants(grade.variants)?.score;
    const basis: Record<string, string | number> = { source: grade.baselineOf ? `baseline:${grade.baselineOf}` : grade.source };
    if (grade.sourceDate) basis.sourceDate = grade.sourceDate;
    if (aa !== undefined) basis.aaIntelligence = aa;
    if (grade.percentile !== undefined) basis.lmarenaPercentile = grade.percentile;
    const modelClass = aa !== undefined ? classForScore(aa, report.bands ?? DEFAULT_CLASS_BANDS) : grade.modelClass;
    basis.classFrom = aa !== undefined ? "artificial-analysis" : basis.source!;
    rows.push({ id: model.id, label: model.label, modelClass, ...(aa !== undefined ? { aa } : {}), ...(grade.percentile !== undefined ? { percentile: grade.percentile } : {}), basis });
  }
  const models: RankingsDocument["models"] = [];
  for (const modelClass of MODEL_CLASSES) {
    const inClass = rows.filter((row) => row.modelClass === modelClass).sort((a, b) =>
      (a.aa === undefined ? 1 : 0) - (b.aa === undefined ? 1 : 0) || (b.aa ?? 0) - (a.aa ?? 0) ||
      (b.percentile ?? -1) - (a.percentile ?? -1) || a.id.localeCompare(b.id));
    inClass.forEach((row, index) => models.push({ id: row.id, label: row.label, class: modelClass, rank: index + 1, basis: row.basis }));
  }
  const aa = report.artificialAnalysis;
  return {
    week, generatedAt,
    method: "Class: the Artificial Analysis Intelligence Index (mean of medium and high effort) on the class bands (Mezcal 50, Plata 44, Reposado 38); a model Artificial Analysis does not list keeps Atomic's LMArena grade. Rank inside a class: that index, highest first, then LMArena overall percentile. docs/chibitek/engine-tiers.md, Model classes.",
    sources: [
      { name: `Artificial Analysis (${AA_ATTRIBUTION})`, url: AA_MODELS_URL, date: aa.fetchedAt?.slice(0, 10) ?? null, origin: aa.origin, rows: aa.rows },
      ...report.sources.map((source) => ({ name: `LMArena ${source.id}`, url: source.url, date: source.publishDate, origin: source.origin, rows: source.rows })),
    ],
    models,
  };
}

/** Refreshes every source live into a scratch directory and builds the
 * document. `apiKey` absent: Artificial Analysis comes from the bundled rows. */
export async function buildRankings(options: { fetch?: FetchLike; apiKey?: () => string | undefined; now?: () => Date } = {}): Promise<{ document: RankingsDocument; errors: string[] }> {
  const base = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const fetch: FetchLike = async (url, init) => (String(url) === CHIBITEK_RANKINGS_URL
    ? { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) } as never
    : base(url, init));
  const now = options.now ?? (() => new Date());
  const dataDir = mkdtempSync(join(tmpdir(), "chibitek-rankings-"));
  try {
    const levels = createModelLevels({ dataDir, fetch, now, apiKey: options.apiKey ?? (() => undefined), log: () => {} });
    const refresh = await levels.refresh();
    const at = now();
    return { document: rankingsFromReport(levels.report(), at.toISOString().slice(0, 10), at.toISOString()), errors: refresh.errors };
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
