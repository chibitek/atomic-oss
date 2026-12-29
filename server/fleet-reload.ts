/** When a settings save rebuilds the provider fleet.
 *
 * Rebuilding disposes every engine process, which ends every running turn.
 * A save that only adds or adjusts something rebuilds during the save when no
 * turn is running; otherwise it waits until none is and then rebuilds once.
 * New turns keep starting on the current fleet in the meantime, so one long
 * turn never stalls every other bot. A save that takes
 * a credential away (cleared, or replaced by a different value) rebuilds at
 * once: the old value must not stay usable by a process that already holds
 * it, so that path keeps the turn-ending rebuild and capability revocation. */
import { providerReloadKeys } from "./config.ts";

export type FleetChange = "none" | "now" | "whenIdle";

/** Every string value under the fleet-affecting keys of `patch`, by path. */
export function fleetValues(config: object, patch: object): Map<string, string> {
  const values = new Map<string, string>();
  const visit = (value: unknown, path: string) => {
    if (typeof value === "string") {
      if (value) values.set(path, value);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
    }
  };
  for (const key of providerReloadKeys(patch)) visit((config as Record<string, unknown>)[key], key);
  return values;
}

/** `before` is fleetValues of the config just before the save, `after` the
 * config the save produced. Any value present before and not identical after
 * was removed from the fleet's reach. */
export function classifyFleetChange(patch: object, before: ReadonlyMap<string, string>, after: object): FleetChange {
  if (providerReloadKeys(patch).length === 0) return "none";
  const now = fleetValues(after, patch);
  for (const [path, value] of before) if (now.get(path) !== value) return "now";
  return "whenIdle";
}

export interface FleetReloadDeps {
  /** True while any turn is running on the current fleet. */
  busy: () => boolean;
  /** The single-flight provider-config lock; false when another save holds it. */
  lock: () => boolean;
  unlock: () => void;
  /** Rebuild the whole fleet. Revokes every turn capability. */
  reload: () => Promise<void>;
  log?: (line: string) => void;
  pollMs?: number;
}

export interface FleetReloader {
  /** Rebuild now. The caller already holds the provider-config lock. */
  applyNow: () => Promise<void>;
  /** Rebuild once no turn is running. Repeated requests rebuild once. */
  requestWhenIdle: (keys: readonly string[]) => void;
  /** Rebuild now when no turn is running (the caller holds the lock), so the
   * next turn already sees the save; otherwise requestWhenIdle. */
  applyWhenIdle: (keys: readonly string[]) => Promise<void>;
  /** Start the pending rebuild if the fleet is idle. True when it started. */
  nudge: () => boolean;
  pending: () => boolean;
  /** True while a rebuild that nudge started is running. Callers that would
   * refuse during a rebuild wait for settled() instead. */
  rebuilding: () => boolean;
  /** Resolves when the rebuild that nudge started has finished. */
  settled: () => Promise<void>;
}

export function createFleetReloader(deps: FleetReloadDeps): FleetReloader {
  const pollMs = deps.pollMs ?? 2_000;
  let pendingKeys = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;

  const clearPending = () => {
    pendingKeys = new Set();
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  const nudge = (): boolean => {
    if (pendingKeys.size === 0 || running || deps.busy() || !deps.lock()) return false;
    const keys = [...pendingKeys].join(", ");
    clearPending();
    deps.log?.(`[fleet] running turns finished; applying saved settings (${keys})`);
    running = deps.reload()
      .then(() => deps.log?.("[fleet] engines rebuilt with the saved settings"))
      .catch((error: unknown) => deps.log?.(`[fleet] rebuild failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        deps.unlock();
        running = undefined;
      });
    return true;
  };

  const applyNow = async () => {
    clearPending();
    await deps.reload();
  };
  const requestWhenIdle = (keys: readonly string[]) => {
    for (const key of keys) pendingKeys.add(key);
    deps.log?.(`[fleet] saved ${keys.join(", ")}; engines rebuild once running turns finish`);
    if (!timer) {
      timer = setInterval(nudge, pollMs);
      timer.unref?.();
    }
  };

  return {
    applyNow,
    requestWhenIdle,
    applyWhenIdle: async (keys) => {
      if (deps.busy()) requestWhenIdle(keys);
      else await applyNow();
    },
    nudge,
    pending: () => pendingKeys.size > 0,
    rebuilding: () => running !== undefined,
    settled: () => running ?? Promise.resolve(),
  };
}
