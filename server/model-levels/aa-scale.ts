// Artificial Analysis rescales its Intelligence Index between versions
// (v4.3.2 to v5, 2026-10-27): the same model at the same effort scores
// lower on v5 (Claude Sonnet 5.5 medium 40.8 -> 30.8). The class bands
// (shared/engine-tiers.ts) and the bundled baseline are on v4.3.2, so a live
// fetch on a newer index graded every model a class or two low.
//
// A fetch is put back on the baseline's scale with a straight-line fit over
// the rows both list (same Artificial Analysis id, else the same slug). The
// fit is used only when it is well supported and the scales differ; a fetch
// already on the baseline's scale is left exactly as it is.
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

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The fit from `fetched` onto `baseline`'s scale; null when the two agree
 * or too few rows are shared to say. */
export function aaScale(fetched: readonly AaRow[], baseline: readonly AaRow[]): AaScale | null {
  const byId = new Map(baseline.map((row) => [row.id, row]));
  const bySlug = new Map(baseline.map((row) => [row.slug, row]));
  const pairs: Array<[number, number]> = [];
  for (const row of fetched) {
    const base = byId.get(row.id) ?? bySlug.get(row.slug);
    if (base && Number.isFinite(row.intelligence) && Number.isFinite(base.intelligence)) pairs.push([row.intelligence, base.intelligence]);
  }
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
