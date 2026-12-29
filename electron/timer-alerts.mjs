// Rings timers and alarms (server/timers.ts) from the main process, so they
// sound with Atomic's window closed. The server says what is waiting and what
// is ringing; stopping one goes back through its own route.
const REPEAT_MS = 1_800;
/** A Mac about to ring stays awake this long beforehand; closing the lid still sleeps it. */
export const HOLD_AWAKE_MS = 2 * 60 * 60_000;
const MAC_SOUND = { timer: "/System/Library/Sounds/Glass.aiff", alarm: "/System/Library/Sounds/Sosumi.aiff" };

/** `Notification`, `powerSaveBlocker`, `spawn` and `beep` are Electron's and Node's, passed in for tests.
 * `dismiss(id)` asks the server to stop one; `showWindow()` brings Atomic forward. */
export function createTimerAlerts({ Notification, powerSaveBlocker, spawn, beep, platform, dismiss, showWindow, now = Date.now, log }) {
  let timers = [];
  let blocker = null;
  let chime = null;
  let playing = null;
  const shown = new Map();

  const sound = kind => {
    if (platform !== "darwin") return beep();
    if (playing) return;
    const child = spawn("/usr/bin/afplay", [MAC_SOUND[kind]], { stdio: "ignore" });
    playing = child;
    const over = () => { if (playing === child) playing = null; };
    child.once("exit", over);
    child.once("error", error => { over(); beep(); log?.(`timer sound failed: ${error.message}`); });
  };
  const quiet = () => {
    clearInterval(chime);
    chime = null;
    playing?.kill();
    playing = null;
  };

  const notify = timer => {
    const title = timer.label || (timer.kind === "alarm" ? "Alarm" : "Timer done");
    const time = new Date(timer.endsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const late = timer.ringingSince - timer.endsAt > 60_000;
    const note = new Notification({
      title, silent: true, urgency: "critical", timeoutType: "never",
      body: late ? `This was due at ${time}, while this computer was off or asleep.` : timer.label && timer.kind === "timer" ? "Timer done." : `It is ${time}.`,
      actions: [{ type: "button", text: "Stop" }],
    });
    note.on("action", () => dismiss(timer.id));
    note.on("click", () => { dismiss(timer.id); showWindow(); });
    note.show();
    shown.set(timer.id, note);
  };

  const apply = () => {
    const ringing = timers.filter(timer => timer.ringingSince !== null);
    for (const [id, note] of shown) {
      if (ringing.some(timer => timer.id === id)) continue;
      note.close();
      shown.delete(id);
    }
    for (const timer of ringing) if (!shown.has(timer.id)) notify(timer);
    if (!ringing.length) quiet();
    else if (!chime) {
      const ring = () => sound(timers.some(timer => timer.ringingSince !== null && timer.kind === "alarm") ? "alarm" : "timer");
      ring();
      chime = setInterval(ring, REPEAT_MS);
    }
    const soon = timers.some(timer => timer.endsAt - now() < HOLD_AWAKE_MS);
    if (soon && blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!soon && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  };

  return {
    /** A message from the server child; true when it was about timers. */
    receive(message) {
      if (message?.type !== "openmausbot:timers" || !Array.isArray(message.timers)) return false;
      timers = message.timers;
      apply();
      return true;
    },
    /** A far-off alarm comes into the hold-awake window without any change from the server. */
    check: apply,
    /** The server is gone, so nothing could stop a ring. */
    clear() { timers = []; apply(); },
  };
}
