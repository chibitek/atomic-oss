import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createOllamaMemory, ollamaMemoryPlan, ollamaMemorySettings, ollamaMemoryStatus, rememberOllamaMemory } from "./ollama-memory.mjs";

/** A fake launchd user environment that records every launchctl call. */
function fakeLaunchd(initial = {}) {
  const env = { ...initial };
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    const [verb, key, value] = args;
    if (verb === "getenv") return env[key] !== undefined ? `${env[key]}\n` : "";
    if (verb === "setenv") env[key] = value;
    if (verb === "unsetenv") delete env[key];
    return "";
  };
  return { env, calls, run };
}

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "omb-ollama-memory-"));
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("the toggle is off until switched on, and survives a reread", () => withDir((dir) => {
  assert.deepEqual(ollamaMemorySettings(dir), { enabled: false });
  rememberOllamaMemory(dir, true);
  assert.deepEqual(ollamaMemorySettings(dir), { enabled: true });
  rememberOllamaMemory(dir, false);
  assert.deepEqual(ollamaMemorySettings(dir), { enabled: false });
}));

test("the plan sets only missing values and removes only our own", () => {
  assert.deepEqual(ollamaMemoryPlan(true, { OLLAMA_FLASH_ATTENTION: null, OLLAMA_KV_CACHE_TYPE: null }), [
    ["setenv", "OLLAMA_FLASH_ATTENTION", "1"],
    ["setenv", "OLLAMA_KV_CACHE_TYPE", "q8_0"],
  ]);
  // someone chose q4_0 themselves: turning on leaves it, turning off leaves it
  assert.deepEqual(ollamaMemoryPlan(true, { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q4_0" }), []);
  assert.deepEqual(ollamaMemoryPlan(false, { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q4_0" }), [["unsetenv", "OLLAMA_FLASH_ATTENTION"]]);
  assert.deepEqual(ollamaMemoryPlan(false, { OLLAMA_FLASH_ATTENTION: null, OLLAMA_KV_CACHE_TYPE: null }), []);
});

test("status reports applied, and flags a value the person set themselves", () => {
  assert.deepEqual(ollamaMemoryStatus({ supported: false, enabled: true, values: {} }), { supported: false, enabled: false, applied: false, custom: false, values: {} });
  const on = ollamaMemoryStatus({ supported: true, enabled: true, values: { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" } });
  assert.equal(on.applied, true);
  assert.equal(on.custom, false);
  const theirs = ollamaMemoryStatus({ supported: true, enabled: true, values: { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q4_0" } });
  assert.equal(theirs.applied, false);
  assert.equal(theirs.custom, true);
});

test("switching on sets both values, switching off removes them", () => withDir(async (dir) => {
  const launchd = fakeLaunchd();
  const memory = createOllamaMemory({ platform: "darwin", userData: dir, run: launchd.run });
  const initial = await memory.state();
  assert.equal(initial.enabled, false);
  assert.equal(initial.applied, false);

  const on = await memory.set(true);
  assert.equal(on.enabled, true);
  assert.equal(on.applied, true);
  assert.deepEqual(launchd.env, { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" });

  const off = await memory.set(false);
  assert.equal(off.enabled, false);
  assert.equal(off.applied, false);
  assert.deepEqual(launchd.env, {});
}));

test("a value the person set is never overwritten or removed", () => withDir(async (dir) => {
  const launchd = fakeLaunchd({ OLLAMA_KV_CACHE_TYPE: "q4_0" });
  const memory = createOllamaMemory({ platform: "darwin", userData: dir, run: launchd.run });
  await memory.set(true);
  assert.equal(launchd.env.OLLAMA_KV_CACHE_TYPE, "q4_0");
  assert.equal(launchd.env.OLLAMA_FLASH_ATTENTION, "1");
  await memory.set(false);
  assert.deepEqual(launchd.env, { OLLAMA_KV_CACHE_TYPE: "q4_0" });
}));

test("restore puts values back after logout only when switched on", () => withDir(async (dir) => {
  const launchd = fakeLaunchd();
  const memory = createOllamaMemory({ platform: "darwin", userData: dir, run: launchd.run });
  await memory.restore();
  assert.equal(launchd.calls.length, 0, "a person who never opted in is never touched");

  rememberOllamaMemory(dir, true);
  await memory.restore();
  assert.deepEqual(launchd.env, { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" });
}));

test("off a Mac it does nothing and says so", () => withDir(async (dir) => {
  const launchd = fakeLaunchd();
  const memory = createOllamaMemory({ platform: "linux", userData: dir, run: launchd.run });
  const state = await memory.set(true);
  assert.equal(state.supported, false);
  assert.equal(launchd.calls.length, 0);
}));
