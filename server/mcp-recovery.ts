import { setTimeout as delay } from "node:timers/promises";

/** Only connection/discovery operations belong here, never tool calls. */
export async function recoverMcpCatalog<T>(options: {
  check: () => Promise<T>;
  ready: (value: T) => boolean;
  cancelled: () => boolean;
  retry?: () => Promise<unknown>;
  retryable?: (value: T) => boolean;
  waiting?: () => void;
  waits?: readonly number[];
}): Promise<T | undefined> {
  const waits = options.waits ?? [30_000, 90_000];
  for (let attempt = 0; ; attempt++) {
    if (options.cancelled()) return undefined;
    const value = await options.check();
    if (options.cancelled()) return undefined;
    if (options.ready(value) || attempt === waits.length || options.retryable?.(value) === false) return value;
    if (attempt === 0) options.waiting?.();
    // Check cancellation during the wait without leaving a sleeping turn behind.
    for (let remaining = waits[attempt]!; remaining > 0; remaining -= 250) {
      await delay(Math.min(remaining, 250));
      if (options.cancelled()) return undefined;
    }
    await options.retry?.();
  }
}
