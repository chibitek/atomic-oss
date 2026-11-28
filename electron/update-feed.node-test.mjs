// Installed copies update from whatever feed electron-builder bakes into
// app-update.yml. It must be Chibitek's own feed, never upstream's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { publishFeed } from "../scripts/release-feed.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const builderConfig = readFileSync(join(root, "electron-builder.yml"), "utf8");

test("the packaged update feed is Chibitek's Supabase bucket", () => {
  const feed = publishFeed(builderConfig);
  assert.equal(feed.bucket, "atomic-updates");
  assert.equal(feed.channel, "latest");
});

test("nothing in the builder config points at upstream release hosting", () => {
  assert.doesNotMatch(builderConfig, /^\s*(owner|repo):/m);
  assert.doesNotMatch(builderConfig, /milind-soni|openmausbot-releases|provider:\s*github/i);
});

test("macOS builds are notarized when the release supplies credentials", () => {
  assert.match(builderConfig, /^\s{2}notarize: true$/m);
});
