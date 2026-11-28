// Test files and fixtures must stay out of the packaged app (electron-builder.yml `files`).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const excludes = parse(readFileSync(join(root, "electron-builder.yml"), "utf8")).files
  .filter((pattern) => pattern.startsWith("!"))
  .map((pattern) => pattern.slice(1));
const electronFiles = readdirSync(join(root, "electron"), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
  .map((entry) => relative(root, join(entry.parentPath, entry.name)).split("\\").join("/"));
const excluded = (file) => excludes.some((pattern) => matchesGlob(file, pattern));
const isTestOnly = (file) => /\.(node-test|test)\.[^/]+$/.test(file) || /\.test\./.test(file) || file.startsWith("electron/fixtures/");

test("no test file or fixture under electron/ is packaged", () => {
  const testOnly = electronFiles.filter(isTestOnly);
  assert.ok(testOnly.some((file) => file.endsWith(".node-test.mjs")));
  assert.ok(testOnly.some((file) => file.startsWith("electron/fixtures/")));
  assert.deepEqual(testOnly.filter((file) => !excluded(file)), []);
});

test("runtime sources stay packaged and never load a fixture", () => {
  for (const file of ["electron/main.mjs", "electron/preload.cjs", "electron/elevation-confirm.mjs"]) {
    assert.equal(excluded(file), false, file);
  }
  const offenders = electronFiles
    .filter((file) => /\.(mjs|cjs|js)$/.test(file) && !isTestOnly(file))
    .filter((file) => /fixtures\//.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(offenders, []);
});
