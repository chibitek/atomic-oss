// Keeps this computer's Tailscale identity current while the sidecar runs.
//
// The MagicDNS name used to be read once, at startup. Renaming the machine
// in Tailscale (which changes `ct---mac.tail….ts.net` to `ct-mac.tail….ts.net`)
// then left the sidecar advertising a name that no longer resolves, and every
// phone that refreshed its routes stored the dead name: fine at home over
// Wi-Fi, broken the moment it left. A minute-by-minute re-read costs one
// subprocess and heals that without a restart.
//
// It also answers "can a phone reach me on the tailnet right now?" for the
// Settings panel by dialing this computer's own MagicDNS name. Any HTTP
// answer counts (the device port answers 401 without a token); only a
// failure to connect means the tailnet route is broken.
//
// Nothing here configures Tailscale. The desktop never runs `tailscale
// serve` and never runs `tailscale funnel`: phones reach the sidecar over
// plain HTTP inside the tailnet, and the device port always requires a token.

export interface TailnetHealth {
  /** Current MagicDNS name, e.g. `mac.tail1234.ts.net`. */
  name: string | null;
  /** This computer's 100.64/10 tailnet address. */
  address: string | null;
  /** Whether the device port answered on the MagicDNS name at the last check. */
  reachable: boolean | null;
  /** Epoch ms of the last completed check. */
  checkedAt: number | null;
  /** The name this sidecar advertised before the last rename it noticed. */
  previousName: string | null;
}

export interface TailnetWatchOptions {
  port: number;
  /** Re-read the name from the Tailscale CLI. */
  refresh: () => Promise<void>;
  name: () => string | null;
  address: () => string | null;
  /** True when something answered HTTP at this origin. */
  probe?: (origin: string) => Promise<boolean>;
  log?: (line: string) => void;
  now?: () => number;
}

export interface TailnetWatcher {
  check: () => Promise<TailnetHealth>;
  start: (intervalMs?: number) => void;
  stop: () => void;
  health: () => TailnetHealth;
}

const DEFAULT_INTERVAL_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;

/** Any HTTP status means the listener is up on the tailnet. */
export async function probeTailnetOrigin(origin: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: "manual",
    });
    await response.body?.cancel().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function createTailnetWatcher(options: TailnetWatchOptions): TailnetWatcher {
  const now = options.now ?? Date.now;
  const probe = options.probe ?? probeTailnetOrigin;
  let state: TailnetHealth = {
    name: options.name(),
    address: options.address(),
    reachable: null,
    checkedAt: null,
    previousName: null,
  };
  let timer: ReturnType<typeof setInterval> | null = null;
  let inflight: Promise<TailnetHealth> | null = null;

  const runCheck = async (): Promise<TailnetHealth> => {
    const before = state.name;
    await options.refresh().catch(() => {});
    const name = options.name();
    const address = options.address();
    let previousName = state.previousName;
    if (before && name && before !== name) {
      previousName = before;
      options.log?.(
        `tailscale: this computer's MagicDNS name changed from ${before} to ${name}; ` +
          "paired phones learn the new name the next time they connect",
      );
    } else if (!before && name) {
      options.log?.(`tailscale: reachable as ${name}`);
    }
    const reachable = name && address ? await probe(`http://${name}:${options.port}`) : null;
    state = { name, address, reachable, checkedAt: now(), previousName };
    return state;
  };

  const check = (): Promise<TailnetHealth> => {
    if (inflight) return inflight;
    const run = runCheck().finally(() => {
      if (inflight === run) inflight = null;
    });
    inflight = run;
    return run;
  };

  return {
    check,
    start: (intervalMs = DEFAULT_INTERVAL_MS) => {
      if (timer) return;
      timer = setInterval(() => void check(), intervalMs);
      timer.unref?.();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
    health: () => state,
  };
}
