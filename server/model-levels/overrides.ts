// A person's corrections to the classes, kept in
// DATA_DIR/model-levels-overrides.json:
//
//   {
//     "aliases": { "qwen3.8-flash-next": "qwen3.8-flash", "some-noise": null },
//     "classes": { "ollama::qwen3.8:27b-mlx": "Reposado", "kimi-k3": "Plata" },
//     "bands":   { "Mezcal": 50, "Plata": 44, "Reposado": 38 }
//   }
//
// `aliases` maps a leaderboard name (LMArena, or Artificial Analysis without
// its effort part) to a catalog model id (null ignores the name). `classes`
// sets a model's class; it wins over every source and is shown as an
// override. `bands` are the Intelligence Index cut-offs. Files written before
// classes held `levels` ({ id: { "*": "L1" } }); those read as classes, L1
// Mezcal to L4 Añejo. Anything malformed is dropped entry by entry and
// reported, never guessed at. Settings writes the file through
// writeOverrides, atomically.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { MODEL_CLASSES, toModelClass, type ClassBands, type ModelClass } from "../../shared/engine-tiers.ts";
import { writeFileAtomic } from "../atomic.ts";
import { modelKey } from "./model-ids.ts";
import type { ModelLevelOverrides } from "./types.ts";

export const OVERRIDES_FILE = "model-levels-overrides.json";

/** Legacy `levels` entries: the all-capabilities value, else the first of
 * these that is set. */
const LEGACY_CAPABILITY_ORDER = ["*", "agent", "coding", "writing", "search", "tools"];

/** A model id a person may override: 1-200 printable characters, no
 * surrounding spaces. */
export const isOverrideModelId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 200 && id.trim() === id && [...id].every((char) => char.charCodeAt(0) >= 0x20);

/** Bands a person may set: whole or decimal scores 0-100, strictly falling
 * from Mezcal to Reposado. */
export function checkedBands(value: unknown): ClassBands | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const valid = (entry: unknown): entry is number => typeof entry === "number" && Number.isFinite(entry) && entry >= 0 && entry <= 100;
  if (!valid(raw.Mezcal) || !valid(raw.Plata) || !valid(raw.Reposado)) return undefined;
  if (!(raw.Mezcal > raw.Plata && raw.Plata > raw.Reposado)) return undefined;
  if (Object.keys(raw).some((key) => !["Mezcal", "Plata", "Reposado"].includes(key))) return undefined;
  return { Mezcal: raw.Mezcal, Plata: raw.Plata, Reposado: raw.Reposado };
}

export function parseOverrides(raw: unknown): { overrides: ModelLevelOverrides; problems: string[] } {
  const overrides: ModelLevelOverrides = { aliases: {}, classes: {} };
  const problems: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (raw !== undefined) problems.push("overrides must be a JSON object");
    return { overrides, problems };
  }
  const { aliases, classes, levels, bands } = raw as Record<string, unknown>;
  if (aliases && typeof aliases === "object" && !Array.isArray(aliases)) {
    for (const [name, target] of Object.entries(aliases)) {
      if (target === null || (typeof target === "string" && target.trim())) overrides.aliases[name] = target === null ? null : target.trim();
      else problems.push(`aliases.${name}: expected a model id or null`);
    }
  }
  if (levels && typeof levels === "object" && !Array.isArray(levels)) {
    for (const [id, set] of Object.entries(levels)) {
      if (!set || typeof set !== "object" || Array.isArray(set)) {
        problems.push(`levels.${id}: expected { capability: level }`);
        continue;
      }
      const entry = set as Record<string, unknown>;
      const key = LEGACY_CAPABILITY_ORDER.find((capability) => toModelClass(entry[capability]) !== undefined);
      if (key) overrides.classes[id] = toModelClass(entry[key])!;
      else problems.push(`levels.${id}: expected one of L1-L4`);
    }
  }
  if (classes && typeof classes === "object" && !Array.isArray(classes)) {
    for (const [id, value] of Object.entries(classes)) {
      const modelClass = toModelClass(value);
      if (modelClass && isOverrideModelId(id)) overrides.classes[id] = modelClass;
      else problems.push(`classes.${id}: expected one of ${MODEL_CLASSES.join(", ")}`);
    }
  }
  if (bands !== undefined) {
    const checked = checkedBands(bands);
    if (checked) overrides.bands = checked;
    else problems.push("bands: expected { Mezcal, Plata, Reposado } scores from 0 to 100, highest first");
  }
  return { overrides, problems };
}

export function readOverrides(path: string): { overrides: ModelLevelOverrides; problems: string[] } {
  if (!existsSync(path)) return parseOverrides(undefined);
  try {
    return parseOverrides(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return { overrides: { aliases: {}, classes: {} }, problems: [`${path}: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

/** Writes the overrides back in the current shape (legacy `levels` become
 * `classes`), keeping a person's aliases. */
export function writeOverrides(path: string, overrides: ModelLevelOverrides): void {
  const file: Record<string, unknown> = {};
  if (Object.keys(overrides.aliases).length) file.aliases = overrides.aliases;
  if (Object.keys(overrides.classes).length) file.classes = overrides.classes;
  if (overrides.bands) file.bands = overrides.bands;
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`);
}

/** One model's class override set (a class) or removed (null). An override
 * under another spelling of the id ("claude-opus-4-6" for "claude-opus-4.6")
 * is the same override (classifyModels), so it goes too: otherwise Settings
 * could neither change nor clear it. */
export function withClassOverride(overrides: ModelLevelOverrides, id: string, modelClass: ModelClass | null): ModelLevelOverrides {
  const key = modelKey(id);
  const classes = Object.fromEntries(Object.entries(overrides.classes).filter(([other]) => modelKey(other) !== key));
  if (modelClass) classes[id] = modelClass;
  return { ...overrides, classes };
}
