// Shows what a change to model grading does to a real install: every model id
// whose class differs between the classes the running app last saved and the
// classes this checkout gives the same rows and overrides.
//
//   node --experimental-strip-types scripts/model-class-diff.ts
//   node --experimental-strip-types scripts/model-class-diff.ts --data-dir ~/.atomic-app --limit 200
//   node --experimental-strip-types scripts/model-class-diff.ts --id claude-fable-5-2 --id kimi-k3
//
// "Before" is the `classes` map in DATA_DIR/model-levels.json, written by the
// app at its last refresh. "After" regrades the same cached rows here, with
// every cached id offered back as an engine's model. The cache keeps neither
// the engines' labels nor the order they listed their models in, so each id
// stands in for its own label: a class the app gave through a label alone
// ("Muse Wonder (Max)" for muse-wonder-1.0-max) shows here as a change that
// the app will not make. Reads copies of the files; nothing is written to
// the data directory and nothing is fetched.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { MODEL_CLASSES, type ModelClass } from "../shared/engine-tiers.ts";
import { AA_CACHE_FILE, CACHE_FILE, type CacheFile } from "../server/model-levels/cache.ts";
import { CHIBITEK_RANKINGS_CACHE } from "../server/model-levels/chibitek-rankings.ts";
import { createModelLevels } from "../server/model-levels/index.ts";
import { OVERRIDES_FILE } from "../server/model-levels/overrides.ts";

const args = process.argv.slice(2);
const values = (flag: string) => args.flatMap((arg, index) => (arg === flag && args[index + 1] ? [args[index + 1]!] : []));
const dataDir = (values("--data-dir")[0] ?? join(homedir(), ".atomic-app")).replace(/^~(?=\/)/, homedir());
const limit = Number(values("--limit")[0] ?? 60);
const only = values("--id");

const cachePath = join(dataDir, CACHE_FILE);
if (!existsSync(cachePath)) {
  console.error(`No ${CACHE_FILE} in ${dataDir}: the app has not refreshed its model classes yet.`);
  process.exit(1);
}
const before = (JSON.parse(readFileSync(cachePath, "utf8")) as Partial<CacheFile>).classes ?? {};
const ids = Object.keys(before).sort();

const work = mkdtempSync(join(tmpdir(), "model-class-diff-"));
for (const file of [CACHE_FILE, AA_CACHE_FILE, CHIBITEK_RANKINGS_CACHE, OVERRIDES_FILE]) {
  if (existsSync(join(dataDir, file))) copyFileSync(join(dataDir, file), join(work, file));
}
const DRIVER = "offered";
// The cached ids are bare (aliases.ts, bareModelId), and some would lose a
// second prefix if read as an engine's id again ("ollama-local:glm-5.3"), so
// each goes back in behind a provider prefix of its own.
const offeredAs = (id: string) => (id.includes("::") ? id : `offered:${id}`);
const levels = createModelLevels({ dataDir: work, apiKey: () => undefined, log: () => {} });
levels.setOffered(ids.map((id) => ({ driverKind: DRIVER, model: offeredAs(id), label: id })));

interface After { modelClass: ModelClass; note: string }
const after = new Map<string, After>(ids.map((id) => {
  const grade = levels.classOf(DRIVER, offeredAs(id));
  const from = grade?.inheritedFrom ? ` from ${grade.inheritedFrom}` : "";
  return [id, { modelClass: grade?.modelClass ?? "Añejo", note: grade ? `${grade.source}${from}` : "ungraded" }];
}));
rmSync(work, { recursive: true, force: true });

const tally = (classOf: (id: string) => ModelClass) =>
  MODEL_CLASSES.map((modelClass) => `${modelClass} ${ids.filter((id) => classOf(id) === modelClass).length}`).join(", ");
const rank = (modelClass: ModelClass) => MODEL_CLASSES.indexOf(modelClass);
const changed = ids.filter((id) => before[id] !== after.get(id)!.modelClass)
  .sort((a, b) => rank(after.get(a)!.modelClass) - rank(after.get(b)!.modelClass) || rank(before[a]!) - rank(before[b]!) || a.localeCompare(b));

console.log(`${ids.length} model ids from ${cachePath}`);
console.log(`before: ${tally((id) => before[id]!)}`);
console.log(`after:  ${tally((id) => after.get(id)!.modelClass)}`);
if (only.length) {
  for (const id of only) {
    const grade = after.get(id);
    console.log(grade ? `${id}: ${before[id]} -> ${grade.modelClass} (${grade.note})` : `${id}: not in the cached classes`);
  }
} else {
  const moves = new Map<string, number>();
  for (const id of changed) {
    const move = `${before[id]} -> ${after.get(id)!.modelClass}`;
    moves.set(move, (moves.get(move) ?? 0) + 1);
  }
  console.log(`${changed.length} changed${moves.size ? `: ${[...moves].map(([move, count]) => `${move} ${count}`).join(", ")}` : ""}`);
  for (const id of changed.slice(0, limit)) {
    const grade = after.get(id)!;
    console.log(`  ${id}: ${before[id]} -> ${grade.modelClass} (${grade.note})`);
  }
  if (changed.length > limit) console.log(`  ... and ${changed.length - limit} more (--limit ${changed.length} shows all)`);
}
