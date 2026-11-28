// An unattended update restarts the app, which ends every running turn and
// routine run. Keyboard and mouse idle says the person stepped away, not that
// the bots did, so the idle auto-install also asks the harness server whether
// any work is in progress and waits while there is.
const BUSY_ROUTES = ["/api/bots?messages=0", "/api/routines/wake"];

/** True when the two snapshots show a bot turn or a routine run in progress. */
export function harnessWorkInProgress(botsBody, wakeBody) {
  const bots = Array.isArray(botsBody?.bots) ? botsBody.bots : [];
  for (const bot of bots) {
    if (bot?.busy === true) return true;
    if (Array.isArray(bot?.tasks) && bot.tasks.some((task) => task?.busy === true)) return true;
  }
  const groups = Array.isArray(botsBody?.groups) ? botsBody.groups : [];
  if (groups.some((group) => typeof group?.busyBotId === "string" && group.busyBotId)) return true;
  return wakeBody?.hold === true && wakeBody.reason === "running";
}

/** Returns an async check: true means "postpone the install". A server that
 * is known to be down has nothing running. One that is up but does not give
 * a clear answer may be mid-turn, so that also postpones. */
export function createHarnessBusyCheck({ serverRunning, origin, headers = () => ({}), fetch: request = globalThis.fetch, timeoutMs = 5_000 }) {
  return async function botsBusy() {
    if (!serverRunning()) return false;
    try {
      const [bots, wake] = await Promise.all(BUSY_ROUTES.map(async (route) => {
        const response = await request(`${origin()}${route}`, {
          headers: headers(),
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) throw new Error(`status ${response.status}`);
        const body = await response.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("unexpected body");
        return body;
      }));
      if (!Array.isArray(bots.bots) || typeof wake.hold !== "boolean") return true;
      return harnessWorkInProgress(bots, wake);
    } catch {
      return true;
    }
  };
}

/** The idle auto-install timer. `ready()` says a downloaded update may be
 * installed automatically; `busy()` is the check above. A manual install goes
 * through installNow(), which never asks whether bots are working. */
export function createIdleAutoInstall({
  ready,
  idleSeconds,
  busy = async () => false,
  install,
  idleThresholdSeconds = 5 * 60,
  intervalMs = 60_000,
  // Looked up at call time, so a replaced global timer is the one used.
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (handle) => clearInterval(handle),
}) {
  let timer = null;
  let generation = 0;
  let checking = false;

  function cancel() {
    generation += 1;
    if (timer !== null) clearIntervalFn(timer);
    timer = null;
  }

  async function attempt() {
    if (!ready()) return cancel();
    if (checking || idleSeconds() < idleThresholdSeconds) return undefined;
    const mine = generation;
    checking = true;
    let postponed = true;
    try {
      postponed = (await busy()) !== false;
    } catch {
      postponed = true;
    } finally {
      checking = false;
    }
    if (mine !== generation) return undefined;
    if (!ready()) return cancel();
    // The answer took a moment: the person may be back at the keyboard.
    if (postponed || idleSeconds() < idleThresholdSeconds) return undefined;
    cancel();
    return install();
  }

  function schedule() {
    cancel();
    if (!ready()) return;
    timer = setIntervalFn(() => { void attempt(); }, intervalMs);
    timer?.unref?.();
    void attempt();
  }

  function installNow() {
    cancel();
    return install();
  }

  return { schedule, cancel, installNow, attempt };
}
