import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Where the Chibitek sign-in may travel in Electron main. The session lives in
// credentials.bin and reaches the embedded server only over the private
// utility-process port, so it must never be in the server's environment, in
// config.json, or on the renderer bridge.
const mainSource = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
const preloadSource = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `section moved: ${start}`);
  return source.slice(from, to);
}

test("the server's spawn environment carries no Chibitek session", () => {
  const env = section(mainSource, "const childEnv = {", "};\n  delete childEnv.OMB_BROWSER_CONNECTION;");
  assert.doesNotMatch(env, /stiki/i);
});

test("the session reaches the server only as a private port message", () => {
  const sync = section(mainSource, "function syncStikiSession(proc, requestId) {", "\n}\n");
  assert.match(sync, /proc\.postMessage\(stikiSessionMessage\(/);
  assert.doesNotMatch(mainSource, /config\.json[^\n]*stiki|stiki[^\n]*config\.json/i);
});

test("the renderer gets the state, never a token", () => {
  const publish = section(mainSource, "function publishStikiState() {", "\n}\n");
  assert.match(publish, /stikiSignIn\?\.state\(\)/);
  assert.doesNotMatch(publish, /serverSession|accessToken/);
  const handlers = section(mainSource, 'ipcMain.handle("stiki:state"', 'ipcMain.handle("companion-account:state"');
  assert.doesNotMatch(handlers, /serverSession|accessToken/);
  const bridge = section(preloadSource, "stiki: {", "\n  },\n");
  assert.doesNotMatch(bridge, /token/i);
});
