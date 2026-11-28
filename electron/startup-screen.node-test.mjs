import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { startupArtPath, startupScreenHtml } from "./startup-screen.mjs";

const iconPath = fileURLToPath(new URL("./resources/app-icon.png", import.meta.url));
const artPath = fileURLToPath(new URL("../public/avatars/chibi-orchestrator.png", import.meta.url));

test("the startup window shows Chibi's animated mark on every platform", () => {
  const html = startupScreenHtml(iconPath, { artPath, now: 0 });
  assert.match(html, /<svg class="chibi-mark"/);
  assert.equal(html.match(/class="chibi-mark-orbit"/g).length, 3);
  assert.match(html, /prefers-reduced-motion:reduce\)\{\.chibi-mark-orbit\{display:none\}/);
  assert.match(html, /Opening your workspace/);
  assert.match(html, /color-scheme:light/);
  assert.match(html, /backdrop-filter:blur/);
  assert.doesNotMatch(html, /#242529|#161719|#111214/);
  assert.doesNotMatch(html, /<img /);
});

test("missing art falls back to the app icon instead of failing startup", () => {
  assert.equal(startupArtPath(["/nope/chibi.png", artPath], iconPath), artPath);
  assert.equal(startupArtPath(["/nope/chibi.png"], iconPath), iconPath);
});
