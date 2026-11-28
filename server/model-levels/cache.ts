// Last good rows on disk. DATA_DIR/model-levels.json keeps the LMArena rows
// with their dates (so a change to the alias table or an override regrades
// without a network trip) and the classes they produced;
// DATA_DIR/model-classes-aa.json keeps the last Artificial Analysis rows
// (never the API key). Written atomically; a missing or unreadable file falls
// back to the bundled baselines.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import type { AaRow, AaSnapshot, GradedModel, LeaderboardRow, ModelClass, SourceSnapshot } from "./types.ts";

export const CACHE_FILE = "model-levels.json";
export const AA_CACHE_FILE = "model-classes-aa.json";
const VERSION = 2;
const AA_VERSION = 1;

export interface CacheFile {
  version: number;
  savedAt: string;
  snapshots: SourceSnapshot[];
  /** Model id -> class, as graded when saved. */
  classes: Record<string, ModelClass>;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function validRow(row: unknown): row is LeaderboardRow {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return typeof r.name === "string" && typeof r.organization === "string" &&
    finite(r.score) && finite(r.lower) && finite(r.upper) && finite(r.rank);
}

/** Snapshots that pass a shape check; anything else is ignored. */
export function validSnapshots(value: unknown, knownSources: ReadonlySet<string>): SourceSnapshot[] {
  if (!Array.isArray(value)) return [];
  const out: SourceSnapshot[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    if (typeof s.source !== "string" || !knownSources.has(s.source)) continue;
    if (typeof s.publishDate !== "string" || typeof s.fetchedAt !== "string" || !Array.isArray(s.rows)) continue;
    const rows = s.rows.filter(validRow);
    if (rows.length === 0) continue;
    out.push({ source: s.source, publishDate: s.publishDate, fetchedAt: s.fetchedAt, rows });
  }
  return out;
}

export function readCache(path: string, knownSources: ReadonlySet<string>): SourceSnapshot[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<CacheFile>;
    // Version 1 (levels) held the same rows; only the grades changed shape.
    if (parsed.version !== VERSION && parsed.version !== 1) return [];
    return validSnapshots(parsed.snapshots, knownSources);
  } catch {
    return [];
  }
}

export function writeCache(path: string, snapshots: readonly SourceSnapshot[], models: readonly GradedModel[], now: Date): void {
  const classes: CacheFile["classes"] = {};
  for (const model of models) classes[model.id] = model.modelClass.modelClass;
  const file: CacheFile = { version: VERSION, savedAt: now.toISOString(), snapshots: [...snapshots], classes };
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify(file)}\n`);
}

const nullableFinite = (value: unknown) => value === null || finite(value);

function validAaRow(row: unknown): row is AaRow {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return typeof r.id === "string" && typeof r.name === "string" && typeof r.slug === "string" && typeof r.creator === "string" &&
    (r.releaseDate === null || typeof r.releaseDate === "string") && finite(r.intelligence) &&
    nullableFinite(r.pricePer1M) && nullableFinite(r.tokensPerSecond) && (r.costPerTask === undefined || finite(r.costPerTask));
}

/** The last Artificial Analysis rows, or null when there are none. */
export function readAaCache(path: string): AaSnapshot | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; snapshot?: { fetchedAt?: unknown; rows?: unknown } };
    if (parsed.version !== AA_VERSION || typeof parsed.snapshot?.fetchedAt !== "string" || !Array.isArray(parsed.snapshot.rows)) return null;
    const rows = parsed.snapshot.rows.filter(validAaRow);
    return rows.length ? { fetchedAt: parsed.snapshot.fetchedAt, rows } : null;
  } catch {
    return null;
  }
}

export function writeAaCache(path: string, snapshot: AaSnapshot, now: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify({ version: AA_VERSION, savedAt: now.toISOString(), snapshot })}\n`);
}
