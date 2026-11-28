// The weekly Chibitek rankings document Atomic reads for class order
// (server/model-levels/chibitek-rankings.ts). Builds it from live public
// sources (server/model-levels/rankings-build.ts), checks that Atomic itself
// accepts it, and writes it under docs/chibitek/rankings/:
//
//   node --experimental-strip-types scripts/model-rankings.ts            # build only, keyless
//   node --experimental-strip-types scripts/model-rankings.ts --aa-key   # also live Artificial Analysis
//                                                                        # (ARTIFICIAL_ANALYSIS_API_KEY or ~/.atomic/.env)
//   node --experimental-strip-types scripts/model-rankings.ts --publish  # build, then upload to the feed
//
// --publish uploads to the atomic-updates bucket at the exact object the app
// reads, with the release feed upload key (ATOMIC_FEED_UPLOAD_KEY, else
// 1Password, scripts/release-secrets.mjs). The key is never printed.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MODEL_CATALOG } from "../server/model-levels/aliases.ts";
import { artificialAnalysisKey } from "../server/model-levels/artificial-analysis.ts";
import { CHIBITEK_RANKINGS_URL, parseRankings } from "../server/model-levels/chibitek-rankings.ts";
import { buildRankings } from "../server/model-levels/rankings-build.ts";

const args = new Set(process.argv.slice(2));
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { document, errors } = await buildRankings(args.has("--aa-key") ? { apiKey: () => artificialAnalysisKey() } : {});
for (const error of errors) console.warn(`source warning: ${error}`);
const parsed = parseRankings(document, MODEL_CATALOG, new Date().toISOString());
if (!parsed || parsed.rankings.rows.length !== document.models.length) {
  throw new Error(`Atomic would not accept this document (${parsed?.unknown.join(", ") ?? "rejected whole"})`);
}
const text = `${JSON.stringify(document, null, 2)}\n`;
const file = join(root, "docs", "chibitek", "rankings", `model-rankings-${document.week}.json`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, text);
const counts = Object.entries(Object.groupBy(document.models, (model) => model.class)).map(([name, list]) => `${name} ${list?.length ?? 0}`);
console.log(`week ${document.week}: ${document.models.length} models (${counts.join(", ")}) -> ${file}`);

if (args.has("--publish")) {
  const { feedUploadKey } = await import("./release-secrets.mjs");
  const key: string = feedUploadKey();
  const url = CHIBITEK_RANKINGS_URL.replace("/storage/v1/object/public/", "/storage/v1/object/");
  const response = await fetch(url, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "x-upsert": "true", "cache-control": "max-age=300", "content-type": "application/json" },
    body: text,
  });
  if (!response.ok) throw new Error(`upload failed: HTTP ${response.status} ${await response.text()}`);
  const check = await fetch(`${CHIBITEK_RANKINGS_URL}?fresh=${Date.now()}`, { cache: "no-store" });
  console.log(`published ${CHIBITEK_RANKINGS_URL} (public read: HTTP ${check.status})`);
}
