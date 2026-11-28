// Artificial Analysis, the primary source of model classes
// (docs/chibitek/engine-tiers.md, "Model classes"). Its free Data API:
//
//   GET https://artificialanalysis.ai/api/v2/data/llms/models
//   x-api-key: <key>
//
// returns { status, prompt_options, data: [...] }, one row per model and
// effort variant ("GPT-6 Astra (medium)"), each with `evaluations`
// (artificial_analysis_intelligence_index among them), `pricing` and
// `median_output_tokens_per_second`. The free tier allows 1,000 requests a
// day; Atomic makes one a week. Attribution to https://artificialanalysis.ai/
// is required wherever the data is shown.
//
// The key is read from the process environment, else from the
// ARTIFICIAL_ANALYSIS_API_KEY line of ~/.atomic/.env (Atomic Engine's file).
// It is sent only to Artificial Analysis: never stored in config.json,
// written to the cache, logged, or returned by any API.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { FetchLike } from "./fetch.ts";
import type { AaEffort, AaRow, AaSnapshot } from "./types.ts";

export const AA_MODELS_URL = "https://artificialanalysis.ai/api/v2/data/llms/models";
export const AA_KEY_VARIABLE = "ARTIFICIAL_ANALYSIS_API_KEY";
export const AA_ATTRIBUTION = "Model intelligence, price and speed data from Artificial Analysis (https://artificialanalysis.ai/).";

/** The key from `env`, else from the env file's ARTIFICIAL_ANALYSIS_API_KEY
 * line (`KEY=value` or `export KEY="value"`); undefined when neither has one. */
export function artificialAnalysisKey(
  env: NodeJS.ProcessEnv = process.env,
  envFile: string = join(homedir(), ".atomic", ".env"),
): string | undefined {
  const fromEnv = env[AA_KEY_VARIABLE]?.trim();
  if (fromEnv) return fromEnv;
  let text: string;
  try {
    if (!existsSync(envFile)) return undefined;
    text = readFileSync(envFile, "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?ARTIFICIAL_ANALYSIS_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[1]!;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2]!;
    value = value.trim();
    return value || undefined;
  }
  return undefined;
}

const EFFORT_WORD = /^(max|xhigh|x-high|high|medium|low|minimal)(?: effort)?$/;

/** Splits an Artificial Analysis name into the model and its effort variant.
 * The parenthetical's effort ("High Effort", "(medium)"), reasoning mode and
 * fallback notes are taken off; anything else in it stays part of the name,
 * so "Qwen3.8 Max (0902)" is its own model. A non-reasoning row is
 * `non-reasoning` whatever effort it names. */
export function parseAaName(name: string): { base: string; effort: AaEffort } {
  const trimmed = name.trim();
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(trimmed);
  if (!match) return { base: trimmed, effort: "default" };
  const keep: string[] = [];
  let effort: AaEffort | undefined;
  let nonReasoning = false;
  for (const token of match[2]!.split(",").map((part) => part.trim()).filter(Boolean)) {
    const lower = token.toLowerCase();
    const word = EFFORT_WORD.exec(lower);
    if (word) {
      effort = word[1] === "x-high" ? "xhigh" : word[1] as AaEffort;
      continue;
    }
    if (lower === "non-reasoning" || lower === "non reasoning") {
      nonReasoning = true;
      continue;
    }
    if (/^(adaptive )?reasoning$/.test(lower) || lower.endsWith("fallback")) continue;
    keep.push(token);
  }
  const base = keep.length ? `${match[1]} (${keep.join(", ")})` : match[1]!;
  return { base, effort: nonReasoning ? "non-reasoning" : effort ?? "default" };
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** Reads the API's response into rows. A row without a name, an id or an
 * Intelligence Index is dropped rather than guessed at; a speed of 0 means
 * "not measured". */
export function parseAaResponse(body: unknown): AaRow[] {
  const data = body && typeof body === "object" && !Array.isArray(body) ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) throw new Error("Artificial Analysis: unexpected response (no data list)");
  const rows: AaRow[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    const id = typeof r.id === "string" ? r.id : "";
    const evaluations = r.evaluations && typeof r.evaluations === "object" ? r.evaluations as Record<string, unknown> : {};
    const intelligence = num(evaluations.artificial_analysis_intelligence_index);
    if (!name || !id || intelligence === null) continue;
    const pricing = r.pricing && typeof r.pricing === "object" ? r.pricing as Record<string, unknown> : {};
    const creator = r.model_creator && typeof r.model_creator === "object" ? r.model_creator as Record<string, unknown> : {};
    const speed = num(r.median_output_tokens_per_second);
    rows.push({
      id,
      name,
      slug: typeof r.slug === "string" ? r.slug : "",
      creator: typeof creator.name === "string" ? creator.name : "",
      releaseDate: typeof r.release_date === "string" ? r.release_date : null,
      intelligence,
      pricePer1M: num(pricing.price_1m_blended_3_to_1),
      tokensPerSecond: speed !== null && speed > 0 ? speed : null,
    });
  }
  return rows;
}

/** One request to the Data API. Errors name the status, never the key. */
export async function fetchArtificialAnalysis(
  key: string,
  options: { fetch: FetchLike; now?: () => Date; timeoutMs?: number },
): Promise<AaSnapshot> {
  const response = await options.fetch(AA_MODELS_URL, {
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    headers: { accept: "application/json", "x-api-key": key },
  });
  if (!response.ok) {
    const why = response.status === 401 ? "the API key was refused" : response.status === 429 ? "the daily request limit was reached" : "request failed";
    throw new Error(`artificial-analysis: HTTP ${response.status} (${why})`);
  }
  const rows = parseAaResponse(await response.json());
  if (rows.length === 0) throw new Error("artificial-analysis: no usable rows");
  return { fetchedAt: (options.now?.() ?? new Date()).toISOString(), rows };
}
