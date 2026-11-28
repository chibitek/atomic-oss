// generate-emoji-catalog.mjs | Atomic Engineering | 2026-10-26
// Regenerate the bundled desktop and iOS Unicode catalog.
// Run: node scripts/generate-emoji-catalog.mjs
// Regenerate the shared desktop/iOS catalog from pinned official Unicode data.
// No runtime download and no third-party emoji images or font dependency.
import { writeFile } from "node:fs/promises";
const version = "18.0.0";
const response = await fetch(`https://www.unicode.org/Public/${version}/emoji/emoji-test.txt`);
if (!response.ok) throw new Error(`Unicode catalog request failed: ${response.status}`);
const entries = [];
let category = "";
for (const line of (await response.text()).split(/\r?\n/)) {
  if (line.startsWith("# group: ")) category = line.slice(9);
  const match = /^([0-9A-F ]+)\s*; fully-qualified\s*#\s*\S+\s+E[\d.]+\s+(.+)$/.exec(line);
  if (match) entries.push([String.fromCodePoint(...match[1].trim().split(/\s+/).map(code => parseInt(code, 16))), match[2], category]);
}
if (entries.length < 3700 || entries.some(entry => !entry[2])) throw new Error("Incomplete Unicode catalog");
const json = JSON.stringify(entries) + "\n";
for (const path of ["../shared/emoji-catalog.json", "../ios/Sources/CompanionCore/Resources/emoji-catalog.json"])
  await writeFile(new URL(path, import.meta.url), json);
console.log(`Generated ${entries.length} emojis for desktop and iOS from Unicode ${version}`);
