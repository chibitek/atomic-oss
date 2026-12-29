// Wires timer alerts (electron/timer-alerts.mjs) to Electron. Called once from main.mjs.
import { spawn } from "node:child_process";
import { Notification, powerSaveBlocker, shell } from "electron";
import { createTimerAlerts } from "./timer-alerts.mjs";

/** `request(route, init)`: a fetch of this computer's own server as its owner. */
export function registerTimerAlerts({ request, showMainWindow, log }) {
  const alerts = createTimerAlerts({
    Notification, powerSaveBlocker, spawn, log,
    beep: () => shell.beep(),
    platform: process.platform,
    dismiss: id => void request(`/api/timers/${encodeURIComponent(id)}`, { method: "DELETE" })
      .catch(error => log(`timer stop failed: ${error?.message ?? error}`)),
    showWindow: showMainWindow,
  });
  setInterval(alerts.check, 60_000).unref();
  return alerts;
}
