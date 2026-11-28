// Which engines the runtime fleet carries on this OS. The gate itself lives in
// shared/engine-platforms.ts (e.g. Qwen off on Windows for now); this module
// applies it to instance maps so server/config.ts stays a config loader.
import { engineOnPlatform } from "../shared/engine-platforms.ts";
import type { InstanceConfigMap } from "./contracts.ts";

/** Apple Intelligence runs only on Apple silicon Macs; elsewhere the engine
 * is left out of the fleet rather than listed as unavailable. */
export function onDeviceFleet(platform: string = process.platform, arch: string = process.arch): InstanceConfigMap {
  return platform === "darwin" && arch === "arm64"
    ? { appleIntelligence: { driver: "appleIntelligence", displayName: "Apple Intelligence (on this Mac)" } }
    : {};
}

/** An engine switched off on this OS gets no runtime instance: not in the
 * picker, not installable, and a caller looking one up finds nothing to load.
 * Only the runtime map drops it; a saved entry stays on disk and comes back
 * when the engine is turned on again. Mutates and returns `map`. */
export function dropEnginesOffPlatform(map: InstanceConfigMap, platform: string): InstanceConfigMap {
  for (const [id, entry] of Object.entries(map)) {
    if (!engineOnPlatform(entry.driver, platform)) delete map[id];
  }
  return map;
}

/** The runtime map leaves out engines switched off on this OS; a save must not
 * erase them from config.json, so saved entries for them go back into `map`
 * exactly as saved. Mutates and returns `map`. */
export function restoreEnginesOffPlatform(
  map: InstanceConfigMap,
  saved: InstanceConfigMap | undefined,
  platform: string,
): InstanceConfigMap {
  for (const [id, entry] of Object.entries(saved ?? {})) {
    if (!Object.hasOwn(map, id) && !engineOnPlatform(entry.driver, platform)) map[id] = structuredClone(entry);
  }
  return map;
}
