// Artificial Analysis rescales its Intelligence Index between versions
// (v4.3.2 to v5, 2026-10-27): the same model at the same effort scores
// lower on v5 (Claude Sonnet 5.5 medium 40.8 -> 30.8). The class bands
// (shared/engine-tiers.ts) and the bundled baseline are on v4.3.2, so a live
// fetch on a newer index graded every model a class or two low.
//
// A fetch is put back on the baseline's scale with a straight-line fit over
// the rows both list (same Artificial Analysis id, else the same model and
// effort by name, else the same slug). The fit is used only when it is well
// supported and the scales differ; a fetch already on the baseline's scale is
// left exactly as it is.
import { normalizeName } from "./aliases.ts";
import { parseAaName } from "./artificial-analysis.ts";
import type { AaRow, AaSnapshot } from "./types.ts";

export interface AaScale {
  /** Rows matched between the fetch and the baseline. */
  pairs: number;
  /** baseline score ~= slope * fetched score + intercept */
  slope: number;
  intercept: number;
}

/** Fewer shared rows than this and the fetch is used as it is. */
export const MIN_SCALE_PAIRS = 8;
/** Mean gap (points) under which the two are taken to be the same scale. */
export const SAME_SCALE_POINTS = 1;

/** One spelling for a model at one effort: "Claude Opus 5.5 (Adaptive
 * Reasoning, Max Effort, Default Fallback)" and "Claude Opus 5.5 (Max)". */
const nameKey = (row: AaRow) => {
  const { base, effort } = parseAaName(row.name);
  return `${normalizeName(base)}|${effort}`;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** [fetched score, baseline score] for every row both list. */
function sharedRows(fetched: readonly AaRow[], baseline: readonly AaRow[]): Array<[number, number]> {
  const byId = new Map(baseline.map((row) => [row.id, row]));
  const bySlug = new Map(baseline.map((row) => [row.slug, row]));
  const byName = new Map(baseline.map((row) => [nameKey(row), row]));
  const pairs: Array<[number, number]> = [];
  for (const row of fetched) {
    const base = byId.get(row.id) ?? byName.get(nameKey(row)) ?? bySlug.get(row.slug);
    if (base && Number.isFinite(row.intelligence) && Number.isFinite(base.intelligence)) pairs.push([row.intelligence, base.intelligence]);
  }
  return pairs;
}

/** The Intelligence Index generation the baseline and the bands are on. */
const BASELINE_INDEX = 4;

/** Why a fetch cannot be graded: it is on another generation of the index
 * and shares too few rows with the baseline to be put on its scale. Read as
 * it is, every model would land a class or two off. */
export function incomparableIndex(fetched: AaSnapshot, baseline: readonly AaRow[]): string | undefined {
  if (fetched.indexVersion === undefined || Number.parseInt(fetched.indexVersion, 10) === BASELINE_INDEX) return undefined;
  const pairs = sharedRows(fetched.rows, baseline).length;
  return pairs >= MIN_SCALE_PAIRS ? undefined
    : `artificial-analysis: Intelligence Index ${fetched.indexVersion} shares only ${pairs} models with the bundled scores, so it was not used`;
}

/** The fit from `fetched` onto `baseline`'s scale; null when the two agree
 * or too few rows are shared to say. */
export function aaScale(fetched: readonly AaRow[], baseline: readonly AaRow[]): AaScale | null {
  const pairs = sharedRows(fetched, baseline);
  if (pairs.length < MIN_SCALE_PAIRS) return null;
  const n = pairs.length;
  const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / n;
  const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / n;
  const meanGap = pairs.reduce((sum, [x, y]) => sum + Math.abs(y - x), 0) / n;
  if (meanGap < SAME_SCALE_POINTS) return null;
  const sxx = pairs.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
  const sxy = pairs.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0);
  // A flat or upside-down fit means the rows disagree, not a rescale: shift
  // by the mean gap instead of stretching.
  const fitted = sxx > 0 ? sxy / sxx : 0;
  const slope = fitted >= 0.5 && fitted <= 2 ? fitted : 1;
  return { pairs: n, slope: round3(slope), intercept: round3(meanY - slope * meanX) };
}

/** The fetch with every score on the baseline's scale (one decimal, as the
 * index is published); unchanged when `scale` is null. */
export function onBaselineScale(snapshot: AaSnapshot, scale: AaScale | null): AaSnapshot {
  if (!scale) return snapshot;
  return {
    ...snapshot,
    rows: snapshot.rows.map((row) => ({ ...row, intelligence: Math.round((scale.slope * row.intelligence + scale.intercept) * 10) / 10 })),
  };
}
