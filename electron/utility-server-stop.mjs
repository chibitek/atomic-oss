// Stop the harness server child without orphaning what it started.
//
// proc.kill() reaches a POSIX child as SIGTERM, which the server traps to run
// its graceful shutdown. On Windows the same call is TerminateProcess: no
// signal is delivered, nothing is flushed and engine process trees survive,
// still holding the data folder lease and the port. The parent port works on
// every platform, so the request to stop always travels there first.
export const UTILITY_SERVER_SHUTDOWN_MESSAGE = "openmausbot:shutdown";
export const UTILITY_SERVER_STOP_TIMEOUT_MS = 6_500;
const HARD_KILL_WAIT_MS = 2_000;

/** Returns stop(proc, timeoutMs): true once the child exited, false when it
 * is untracked or still running after the budget and one kill(). */
export function createUtilityServerStop({
  exits,
  platform = process.platform,
  defaultTimeoutMs = UTILITY_SERVER_STOP_TIMEOUT_MS,
  hardKillWaitMs = HARD_KILL_WAIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const stopping = new WeakMap();

  async function run(proc, exited, timeoutMs) {
    let done = false;
    const finished = exited.then(() => { done = true; });
    const exitedWithin = (ms) => {
      let timer;
      return Promise.race([
        finished.then(() => true),
        new Promise((resolve) => {
          timer = setTimer(() => resolve(false), ms);
          timer?.unref?.();
        }),
      ]).finally(() => clearTimer(timer));
    };
    let killed = false;
    const killOnce = () => {
      if (killed || done) return;
      killed = true;
      try {
        proc.kill();
      } catch {
        // The tracked exit promise is still the authority. A throw can mean
        // the process crossed the exit boundary immediately before kill().
      }
    };

    let asked = false;
    try {
      proc.postMessage({ type: UTILITY_SERVER_SHUTDOWN_MESSAGE });
      asked = true;
    } catch {
      // No port to ask on: the signal below is all that is left.
    }
    // SIGTERM is itself a graceful request and also ends a child that has not
    // reached its message handler yet, so POSIX keeps sending it at once.
    if (platform !== "win32" || !asked) killOnce();
    if (await exitedWithin(timeoutMs)) return true;
    if (killed) return false;
    killOnce();
    return exitedWithin(hardKillWaitMs);
  }

  return function stopUtilityServer(proc, timeoutMs = defaultTimeoutMs) {
    if (!proc) return Promise.resolve(true);
    const exited = exits.get(proc);
    if (!exited) return Promise.resolve(false);
    let pending = stopping.get(proc);
    if (!pending) {
      pending = run(proc, exited, timeoutMs).finally(() => stopping.delete(proc));
      stopping.set(proc, pending);
    }
    return pending;
  };
}
