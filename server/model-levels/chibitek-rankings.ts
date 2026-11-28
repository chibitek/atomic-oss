// Chibitek rankings: the weekly Perplexity LLM report's atomic-classes
// block, published by Chibitek as one JSON document. It sits in the class
// source chain between a person's override and Artificial Analysis
// (docs/chibitek/engine-tiers.md), so the report decides classes and
// fallback order without an app build; Erick approves each week's publish.
//
// Document shape (anything else is rejected whole, never half-applied):
//   { "week": "2026-10-30",
//     "models": [{ "id": "claude-opus-5.5", "class": "Mezcal", "rank": 1 }],
//     "harnesses": { "grokAgent": 1, "ollamaCloud": 0.5 } }
// `id` is a catalog id or a name the alias table knows (compared the same
// way as leaderboard names, so "claude-opus-5.5" is claude-opus-5-5); `class` is exactly Mezcal, Plata, Reposado or
// Añejo; `rank` orders the class, 1 first. Models the document does not
// name keep their ordinary sources. `harnesses` is optional: driver kind to
// a weight from 0 to 1 that orders rungs inside a class
// (shared/harness-weights.ts); harnesses it leaves out keep their default.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { MODEL_CLASSES, type ModelClass } from "../../shared/engine-tiers.ts";
import { parseHarnessWeights } from "../../shared/harness-weights.ts";
import { writeFileAtomic } from "../atomic.ts";
import { modelKey } from "./model-ids.ts";
import type { CatalogModel } from "./types.ts";
import type { FetchLike } from "./fetch.ts";

export interface ChibitekRanking {
  /** Raw id or name from the document, and the catalog id it resolved to. */
  id: string;
  catalogId: string;
  modelClass: ModelClass;
  rank: number;
}

export interface ChibitekRankings {
  week: string;
  rows: ChibitekRanking[];
  fetchedAt: string;
  /** The document's optional `harnesses` block (shared/harness-weights.ts). */
  harnesses?: Record<string, number>;
}

export const CHIBITEK_RANKINGS_CACHE = "model-rankings-chibitek.json";
const CACHE_VERSION = 1;
/** Where the published document lives: beside the update feed in the public
 * atomic-updates bucket (electron-builder.yml), so it rides the same hosting
 * the releases already depend on. Overridable for staging and tests. */
export const CHIBITEK_RANKINGS_URL =
  process.env.CHIBITEK_RANKINGS_URL ??
  "https://updates.example.invalid/atomic-updates/atomic/feed/model-rankings.json";

const CLASS_SET = new Set<string>(MODEL_CLASSES);

/** The document, validated and resolved against the catalog. Unknown ids
 * are dropped and named in `unknown` so a typo never silently grades the
 * wrong model; a document with no usable rows is rejected whole. */
export function parseRankings(raw: unknown, catalog: readonly CatalogModel[], fetchedAt: string):
  { rankings: ChibitekRankings; unknown: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const doc = raw as Record<string, unknown>;
  if (typeof doc.week !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(doc.week)) return null;
  if (!Array.isArray(doc.models)) return null;
  const byName = new Map<string, string>();
  for (const model of catalog) {
    byName.set(modelKey(model.id), model.id);
    byName.set(modelKey(model.label), model.id);
    for (const name of model.aa ?? []) byName.set(modelKey(name), model.id);
    for (const name of model.leaderboard) byName.set(modelKey(name), model.id);
  }
  const rows: ChibitekRanking[] = [];
  const unknown: string[] = [];
  for (const item of doc.models) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.class !== "string" || !CLASS_SET.has(r.class)) continue;
    if (typeof r.rank !== "number" || !Number.isFinite(r.rank) || r.rank < 1) continue;
    const catalogId = byName.get(modelKey(r.id));
    if (!catalogId) {
      unknown.push(r.id);
      continue;
    }
    rows.push({ id: r.id, catalogId, modelClass: r.class as ModelClass, rank: r.rank });
  }
  if (!rows.length) return null;
  const harnesses = parseHarnessWeights(doc.harnesses);
  return { rankings: { week: doc.week, rows, fetchedAt, ...(harnesses ? { harnesses } : {}) }, unknown };
}

/** Last good document from disk; null when there is none or it is unreadable. */
export function readRankingsCache(path: string, catalog: readonly CatalogModel[]): ChibitekRankings | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; document?: unknown; fetchedAt?: unknown };
    if (parsed.version !== CACHE_VERSION || typeof parsed.fetchedAt !== "string") return null;
    return parseRankings(parsed.document, catalog, parsed.fetchedAt)?.rankings ?? null;
  } catch {
    return null;
  }
}

export function writeRankingsCache(path: string, document: unknown, fetchedAt: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify({ version: CACHE_VERSION, savedAt: fetchedAt.toISOString(), document, fetchedAt: fetchedAt.toISOString() })}\n`);
}

/** One GET, no auth: the document is public, the same way the leaderboards
 * the other sources read are public. */
export async function fetchRankings(options: { fetch: FetchLike; now?: () => Date; url?: string }): Promise<unknown> {
  const response = await options.fetch(options.url ?? CHIBITEK_RANKINGS_URL, {
    signal: AbortSignal.timeout(30_000),
    headers: { accept: "application/json" },
  });
  if (response.ok) return response.json();
  // Supabase Storage answers a missing object with 400 and a NoSuchKey body,
  // not 404; report it as the 404 the caller reads as "not published yet".
  if (response.status === 400) {
    const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
    if (body?.code === "NoSuchKey") throw new Error("chibitek-rankings: HTTP 404");
  }
  throw new Error(`chibitek-rankings: HTTP ${response.status}`);
}
