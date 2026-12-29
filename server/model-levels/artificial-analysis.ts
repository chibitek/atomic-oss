// Artificial Analysis, the primary source of model classes
// (docs/chibitek/engine-tiers.md, "Model classes"). Its free Data API:
//
//   GET https://artificialanalysis.ai/api/v2/language/models/free?page=1
//   x-api-key: <key>
//
// returns { tier, intelligence_index_version, pagination, data: [...] }, one
// row per model and effort variant ("GLM-5.3 (Max)"), each with
// `evaluations` (artificial_analysis_intelligence_index among them), the
// index's cost per task, input and output `pricing`, and `performance_v3`.
// It replaced /api/v2/data/llms/models, which has answered HTTP 410 since
// 2026-11-04 (https://artificialanalysis.ai/data-api/migrate-v2-data). The
// free tier allows 100 requests a day; Atomic reads its few pages once a
// week. Attribution to https://artificialanalysis.ai/ is required wherever
// the data is shown.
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

export const AA_MODELS_URL = "https://artificialanalysis.ai/api/v2/language/models/free";
/** More pages than the list has; a response that never ends stops here. */
const MAX_PAGES = 10;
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
const part = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** The 3:1 input to output price Artificial Analysis publishes, worked out
 * from the two prices where the response has only those (the free tier). */
function blendedPrice(pricing: Record<string, unknown>): number | null {
  const blended = num(pricing.price_1m_blended_3_to_1);
  if (blended !== null) return blended;
  const input = num(pricing.price_1m_input_tokens);
  const output = num(pricing.price_1m_output_tokens);
  return input === null || output === null ? null : Math.round((3 * input + output) / 4 * 1000) / 1000;
}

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
    const intelligence = num(part(r.evaluations).artificial_analysis_intelligence_index);
    if (!name || !id || intelligence === null) continue;
    const creator = part(r.model_creator);
    const speed = num(part(r.performance_v3).mean_output_tokens_per_second) ?? num(r.median_output_tokens_per_second);
    const costPerTask = num(part(part(r.artificial_analysis_intelligence_index_cost).cost_per_task).total_cost);
    rows.push({
      id,
      name,
      slug: typeof r.slug === "string" ? r.slug : "",
      creator: typeof creator.name === "string" ? creator.name : "",
      releaseDate: typeof r.release_date === "string" ? r.release_date : null,
      intelligence,
      pricePer1M: blendedPrice(part(r.pricing)),
      tokensPerSecond: speed !== null && speed > 0 ? speed : null,
      ...(costPerTask !== null && costPerTask > 0 ? { costPerTask } : {}),
    });
  }
  return rows;
}

/** Every page of the Data API's models. Errors name the status, never the key. */
export async function fetchArtificialAnalysis(
  key: string,
  options: { fetch: FetchLike; now?: () => Date; timeoutMs?: number },
): Promise<AaSnapshot> {
  const rows: AaRow[] = [];
  let indexVersion: string | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await options.fetch(`${AA_MODELS_URL}?page=${page}`, {
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      headers: { accept: "application/json", "x-api-key": key },
    });
    if (!response.ok) {
      const why = response.status === 401 ? "the API key was refused" : response.status === 429 ? "the daily request limit was reached"
        : response.status === 410 ? "the endpoint was retired; Atomic needs an update" : "request failed";
      throw new Error(`artificial-analysis: HTTP ${response.status} (${why})`);
    }
    const body: unknown = await response.json();
    rows.push(...parseAaResponse(body));
    const version = part(body).intelligence_index_version;
    if (typeof version === "string" || typeof version === "number") indexVersion = String(version);
    if (part(part(body).pagination).has_more !== true) break;
  }
  if (rows.length === 0) throw new Error("artificial-analysis: no usable rows");
  return { fetchedAt: (options.now?.() ?? new Date()).toISOString(), ...(indexVersion ? { indexVersion } : {}), rows };
}
