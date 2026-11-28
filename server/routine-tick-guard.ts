// A bound on the scheduler's awaits (routines.ts tick): a start or an
// interrupt that never settles fails that one run instead of holding the
// tick, and with it every other routine, forever.

export const ROUTINE_START_BOUND_MS = 2 * 60_000;
export const ROUTINE_INTERRUPT_BOUND_MS = 30_000;

export const ROUTINE_START_TIMED_OUT = "The bot did not start this run in time. Run the routine again, and restart Atomic if it keeps happening.";

/** `work`, or a rejection with `message` once `ms` has passed. The work is
 * not cancelled; whatever it does later is ignored by the caller. */
export function bounded<T>(work: Promise<T> | undefined, ms: number, message: string): Promise<T | undefined> {
  if (!work) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}
