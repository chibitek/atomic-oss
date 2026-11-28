// Offline calibration for answer checks with Jev (docs/chibitek/engine-tiers.md,
// "Answer checks with Jev"). Reads the data directory read-only.
//
//   node --experimental-strip-types scripts/jev-eval.ts            dry run: prints what would be sent, and the cost
//   node --experimental-strip-types scripts/jev-eval.ts --live     asks Jev (needs TYPESAFE_API_KEY) and writes a report
//
// Options: --data-dir <dir> (default $OMB_DATA_DIR or ~/.atomic-app),
// --days <n> (14), --limit <n> (100), --all-turns (not only failover turns),
// --out <file> (live only; default ./jev-calibration-<date>.md).
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { createJevClient } from "../server/jev/client.ts";
import { calibrationReport, collectPairs, estimatePair, scorePairs } from "../server/jev/eval.ts";
import { jevRoute } from "../server/jev/key.ts";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(name);
const count = (name: string, fallback: number) => {
  const value = Number(option(name) ?? fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

const dataDir = resolve(option("--data-dir") ?? process.env.OMB_DATA_DIR ?? join(homedir(), ".atomic-app"));
const pairs = collectPairs({ dataDir, days: count("--days", 14), limit: count("--limit", 100), allTurns: flag("--all-turns") });
const estimate = pairs.reduce((sum, pair) => {
  const one = estimatePair(pair);
  return { tokens: sum.tokens + one.tokens, costUsd: sum.costUsd + one.costUsd };
}, { tokens: 0, costUsd: 0 });

if (!flag("--live")) {
  for (const pair of pairs) console.log(JSON.stringify(pair));
  console.log(`\n${pairs.length} pairs from ${dataDir} (read-only). Nothing was sent.`);
  console.log(`A live run would send about ${estimate.tokens} input tokens to api.typesafe.ai: about $${estimate.costUsd.toFixed(6)} at $0.042 per million.`);
  console.log("Run again with --live (and TYPESAFE_API_KEY set) to ask Jev and write a calibration report.");
  process.exit(0);
}

const route = jevRoute();
if (!route) {
  console.error("No TYPESAFE_API_KEY in the environment or ~/.atomic/.env: nothing was sent.");
  process.exit(1);
}
if (pairs.length === 0) {
  console.error(`No request and reply pairs found in ${dataDir}. Try --all-turns or a larger --days.`);
  process.exit(1);
}
// Offline, so a longer timeout than the hot path's 2 seconds; still no retries.
const results = await scorePairs(pairs, createJevClient({ route, timeoutMs: 15_000 }));
const out = resolve(option("--out") ?? `jev-calibration-${new Date().toISOString().slice(0, 10)}.md`);
writeFileSync(out, calibrationReport(results), { mode: 0o600 });
console.log(`Checked ${results.length} pairs. Report: ${out}`);
