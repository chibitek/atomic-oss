// Where model levels come from, and how each capability weighs its sources.
//
// Every source is a public Hugging Face dataset read without an account. Two
// sources named in the design were inspected on 2026-09-25 and left out,
// because neither publishes a score per model:
//
// - nebius/SWE-rebench-leaderboard holds the benchmark's task instances
//   (repo, patch, tests) by month, the newest split being 2026_03. The
//   per-model results live only on the swe-rebench.com site.
// - gorilla-llm/Berkeley-Function-Calling-Leaderboard holds the BFCL question
//   files (BFCL_v3_*.json) and an eval.yaml; the datasets server reports "No
//   (supported) data files", and there is no results table.
//
// Coding is therefore graded from LMArena's webdev arena alone, and tool
// reliability from its agent tool-hallucination board alone.
import type { Capability, LeaderboardRow } from "./types.ts";

export const LMARENA_DATASET = "lmarena-ai/leaderboard-dataset";

export const ATTRIBUTION =
  "Model scores from the LMArena leaderboard dataset (lmarena-ai/leaderboard-dataset on Hugging Face), " +
  "licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Atomic converts them to percentiles and levels.";

export interface SourceDef {
  /** Stable id used in the cache and the API, e.g. "lmarena:agent". */
  id: string;
  dataset: string;
  config: string;
  split: "latest";
}

const lmarena = (config: string): SourceDef => ({ id: `lmarena:${config}`, dataset: LMARENA_DATASET, config, split: "latest" });

export const SOURCES: readonly SourceDef[] = [
  lmarena("agent"),
  lmarena("agent_task_outcome_explicit"),
  lmarena("agent_steerability"),
  lmarena("agent_tool_hallucination"),
  lmarena("search"),
  lmarena("search_factuality"),
  lmarena("text"),
  lmarena("text_style_control"),
  lmarena("document"),
  lmarena("webdev"),
];

export const SKIPPED_SOURCES: ReadonlyArray<{ dataset: string; reason: string }> = [
  {
    dataset: "nebius/SWE-rebench-leaderboard",
    reason: "Holds the benchmark's task instances, not per-model results (newest split 2026_03).",
  },
  {
    dataset: "gorilla-llm/Berkeley-Function-Calling-Leaderboard",
    reason: "Holds the BFCL question files and eval config, not per-model results.",
  },
];

export const CAPABILITIES: readonly Capability[] = ["agent", "tools", "coding", "search", "writing"];

/** Per capability, each source's weight. A model missing from a source is
 * graded on the sources it has, with their weights rescaled to sum to one. */
export const CAPABILITY_WEIGHTS: Readonly<Record<Capability, Readonly<Record<string, number>>>> = {
  // The overall agent arena leads; finished tasks and following instructions refine it.
  agent: { "lmarena:agent": 0.5, "lmarena:agent_task_outcome_explicit": 0.3, "lmarena:agent_steerability": 0.2 },
  // The tool-hallucination board is saturated (its top 20 scores agreed to
  // twelve digits on 2026-11-18), so its order is noise: it is still fetched
  // and listed, and weighs nothing until it separates models again.
  tools: {},
  coding: { "lmarena:webdev": 1 },
  search: { "lmarena:search": 0.6, "lmarena:search_factuality": 0.4 },
  // Style control removes the length and formatting bias, so it weighs most.
  writing: { "lmarena:text_style_control": 0.4, "lmarena:text": 0.3, "lmarena:document": 0.3 },
};

export function rowsUrl(source: SourceDef, offset: number, length: number): string {
  const q = new URLSearchParams({ dataset: source.dataset, config: source.config, split: source.split, offset: String(offset), length: String(length) });
  return `https://datasets-server.huggingface.co/rows?${q}`;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * Reads LMArena rows into LeaderboardRows. The dataset uses two schemas: the
 * agent boards publish `score` with `score_ci_lower`/`score_ci_upper`, the
 * arena boards `rating` with `rating_lower`/`rating_upper`. Only the
 * `overall` category is kept; rows without a usable name or score are
 * dropped rather than guessed at. `publishDate` is the newest date seen.
 */
export function parseLeaderboardRows(raw: readonly unknown[]): { rows: LeaderboardRow[]; publishDate: string | null } {
  const rows: LeaderboardRow[] = [];
  let publishDate: string | null = null;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (r.category !== undefined && r.category !== "overall") continue;
    const name = typeof r.model_name === "string" ? r.model_name.trim() : "";
    const score = num(r.score) ?? num(r.rating);
    if (!name || score === null) continue;
    const lower = num(r.score_ci_lower) ?? num(r.rating_lower) ?? score;
    const upper = num(r.score_ci_upper) ?? num(r.rating_upper) ?? score;
    rows.push({
      name,
      organization: typeof r.organization === "string" ? r.organization : "",
      score,
      lower: Math.min(lower, score),
      upper: Math.max(upper, score),
      rank: num(r.rank) ?? rows.length + 1,
    });
    const date = typeof r.leaderboard_publish_date === "string" ? r.leaderboard_publish_date : null;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && (!publishDate || date > publishDate)) publishDate = date;
  }
  return { rows, publishDate };
}
