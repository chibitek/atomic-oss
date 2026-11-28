import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { DATA_DIR } from "../../config.ts";
import { BLOCKED_HERMES_MEMORY_PLUGINS } from "../../memory-policy.ts";

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function parseYamlSafe(text: string | null): unknown {
  if (text === null) return null;
  try {
    return parseYaml(text);
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Plugins Hermes would load as a memory provider: the same cheap text check
 * as its plugins/memory/__init__.py (`register_memory_provider` or
 * `MemoryProvider` in the first 8 KB of `<name>/__init__.py`). Hermes gates a
 * plugin on its directory key and its plugin.yaml name, so both are returned. */
function memoryProviderPlugins(pluginsDir: string): string[] {
  let dirs: string[];
  try {
    dirs = readdirSync(pluginsDir);
  } catch {
    return [];
  }
  return dirs.flatMap((dir) => {
    const source = (readText(join(pluginsDir, dir, "__init__.py")) ?? "").slice(0, 8192);
    if (!source.includes("register_memory_provider") && !source.includes("MemoryProvider")) return [];
    const name = record(parseYamlSafe(readText(join(pluginsDir, dir, "plugin.yaml"))))?.name;
    return typeof name === "string" && name.trim() && name.trim() !== dir ? [dir, name.trim()] : [dir];
  });
}

/** Memory in a session Atomic runs is Atomic's (server/memory-policy.ts):
 * PAW locally, Chibitek Nexus when the person's Mochii subscription grants
 * it, and Omi through its MCP server. A signed-in
 * platform's own memory layers (Hermes' built-in notes and user profile, and
 * any `memory.provider` plugin under `<home>/plugins`, such as a community
 * "nexus" plugin) must not load alongside, or the two fight over what the
 * bot remembers. Hermes' managed scope (`HERMES_MANAGED_DIR/config.yaml`,
 * merged per leaf on top of the person's config) turns them off for this
 * child only: nothing under `<home>` is written, no notes are deleted, and a
 * standalone `hermes` keeps its own settings. Returns the overlay directory.
 *
 * ponytail: an operator-provided /etc/hermes (or HERMES_MANAGED_DIR) is
 * shadowed rather than merged; merge it in if a managed fleet ever runs Atomic. */
export function lockHermesMemory(
  env: Record<string, string | undefined>,
  home: string,
  dataDir: string = DATA_DIR,
): string {
  const own = record(record(parseYamlSafe(readText(join(home, "config.yaml"))))?.plugins);
  const disabled = new Set(Array.isArray(own?.disabled) ? own.disabled.map(String) : []);
  for (const name of memoryProviderPlugins(join(home, "plugins"))) disabled.add(name);
  for (const name of BLOCKED_HERMES_MEMORY_PLUGINS) disabled.add(name);
  const overlay = stringifyYaml({
    memory: { provider: "", memory_enabled: false, user_profile_enabled: false },
    plugins: { disabled: [...disabled].sort() },
  });
  const dir = join(dataDir, "hermes-managed", createHash("sha256").update(home).digest("hex").slice(0, 16));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "config.yaml");
  // Hermes caches the overlay by file signature: rewrite only on change.
  if (readText(file) !== overlay) writeFileSync(file, overlay);
  env.HERMES_MANAGED_DIR = dir;
  return dir;
}
