// Use less memory for long chats with local models (Ollama on a Mac).
//
// Atomic does not start Ollama; it talks to whatever serves 127.0.0.1:11434,
// usually the Ollama menu-bar app. That app reads its settings from the
// launchd user environment, so the supported way to change them on macOS is
// `launchctl setenv`, then a restart of Ollama. Two settings together roughly
// halve the memory a long conversation holds (the "KV cache"), at a quality
// cost too small to notice:
//   OLLAMA_FLASH_ATTENTION=1   (required for a compressed cache)
//   OLLAMA_KV_CACHE_TYPE=q8_0  (8-bit cache instead of 16-bit)
//
// launchd forgets these at logout, so while the toggle is on the app sets
// them again every time it starts. A value the person set themselves (say
// OLLAMA_KV_CACHE_TYPE=q4_0) is never overwritten, and switching off only
// removes values that are exactly ours.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const OLLAMA_MEMORY_ENV = Object.freeze({
  OLLAMA_FLASH_ATTENTION: "1",
  OLLAMA_KV_CACHE_TYPE: "q8_0",
});

const KEYS = Object.keys(OLLAMA_MEMORY_ENV);

// ── the remembered toggle (off by default: it changes another app) ───────
const settingsFile = (userData) => path.join(userData, "ollama-memory.json");

export function ollamaMemorySettings(userData) {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(userData), "utf8"));
    return { enabled: parsed?.enabled === true };
  } catch {
    return { enabled: false };
  }
}

/** Temp-and-rename, so a crash mid-write never leaves a truncated file. */
export function rememberOllamaMemory(userData, enabled) {
  const file = settingsFile(userData);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ enabled: enabled === true }, null, 2));
    fs.renameSync(temporary, file);
  } catch {
    try {
      fs.unlinkSync(temporary);
    } catch {
      /* never created, or already renamed */
    }
  }
}

/** `launchctl <args>`; resolves stdout, rejects on failure. */
export function runLaunchctl(args) {
  return new Promise((resolve, reject) => {
    execFile("/bin/launchctl", args, { timeout: 5_000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout ?? ""))));
  });
}

async function readEnv(run) {
  const values = {};
  for (const key of KEYS) {
    const value = (await run(["getenv", key]).catch(() => "")).trim();
    values[key] = value || null;
  }
  return values;
}

/** Pure: what the page shows, from the toggle and what launchd holds. */
export function ollamaMemoryStatus({ supported, enabled, values }) {
  if (!supported) return { supported: false, enabled: false, applied: false, custom: false, values: {} };
  const applied = KEYS.every((key) => values[key] === OLLAMA_MEMORY_ENV[key]);
  const custom = KEYS.some((key) => values[key] !== null && values[key] !== undefined && values[key] !== OLLAMA_MEMORY_ENV[key]);
  return { supported: true, enabled, applied, custom, values };
}

/** Pure: the launchctl calls that move `values` toward the toggle, never
 * touching a value someone else set. */
export function ollamaMemoryPlan(enabled, values) {
  const calls = [];
  for (const key of KEYS) {
    const current = values[key] ?? null;
    const ours = OLLAMA_MEMORY_ENV[key];
    if (enabled && current === null) calls.push(["setenv", key, ours]);
    if (!enabled && current === ours) calls.push(["unsetenv", key]);
  }
  return calls;
}

/**
 * `deps`:
 * - platform: process.platform
 * - userData: the app's userData folder
 * - run(args): Promise<string> — launchctl (runLaunchctl in the app)
 * - log(line)
 */
export function createOllamaMemory(deps) {
  const supported = deps.platform === "darwin";
  const run = deps.run ?? runLaunchctl;

  const state = async () => {
    const enabled = ollamaMemorySettings(deps.userData).enabled;
    if (!supported) return ollamaMemoryStatus({ supported, enabled, values: {} });
    return ollamaMemoryStatus({ supported, enabled, values: await readEnv(run) });
  };

  const reconcile = async () => {
    if (!supported) return state();
    const enabled = ollamaMemorySettings(deps.userData).enabled;
    const values = await readEnv(run);
    for (const call of ollamaMemoryPlan(enabled, values)) {
      await run(call).catch((error) => deps.log?.(`ollama memory: launchctl ${call[0]} ${call[1]} failed: ${error?.message ?? error}`));
    }
    return state();
  };

  return {
    supported,
    state,
    /** On app start: put back what launchd forgot at logout. Only acts when
     * the toggle is on, so a person who never opted in is never touched. */
    async restore() {
      if (!supported || !ollamaMemorySettings(deps.userData).enabled) return;
      await reconcile();
    },
    async set(enabled) {
      if (!supported) return state();
      rememberOllamaMemory(deps.userData, enabled === true);
      return reconcile();
    },
  };
}
