// First launch readiness for the Windows install smoke
// (scripts/smoke-windows-install.mjs), as the app itself decides it
// (electron/main.mjs): it forks the server on 8799, gives it 60 s to answer
// /api/health, then tries 18799 and 28799, twice over, and writes
// "server ready pid=… port=…" to server.log in its log directory
// (app.getPath("logs"), under %APPDATA%) once one answers. The smoke waits
// for that line and that port's answer, up to the app's own budget, and
// fails early when the app exits or has given up on every port.
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

export const SERVER_PORTS = [8799, 18799, 28799];
export const APP_BOOT_BUDGET_MS = 2 * SERVER_PORTS.length * 60_000 + 2_500;
export const READY_CEILING_MS = 7 * 60_000;
const PORT_GAVE_UP = /did not answer \/api\/health within|exited before answering \/api\/health|answered health checks from another process/g;

/** server.log and desktop-crashes.log in every folder the app's log
 * directory can be (Atomic since the rename, OpenMausBot before it). */
export function appLogFiles(appData) {
  return ["Atomic", "OpenMausBot"].map((name) => join(appData, name, "logs"))
    .flatMap((dir) => ["server.log", "desktop-crashes.log"].map((file) => join(dir, file)));
}

/** Reads each log from its size now, so only lines written after this call
 * (this launch's) count. */
export function launchLogReader(files) {
  const offsets = new Map(files.map((file) => [file, existsSync(file) ? statSync(file).size : 0]));
  const since = (file) => {
    if (!existsSync(file)) return "";
    const size = statSync(file).size;
    const from = Math.min(offsets.get(file) ?? 0, size);
    const buffer = Buffer.alloc(size - from);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, from);
    } finally {
      closeSync(fd);
    }
    return buffer.toString("utf8");
  };
  return {
    files,
    server: () => files.filter((file) => file.endsWith("server.log")).map(since).join(""),
    crashes: () => files.filter((file) => file.endsWith("desktop-crashes.log")).map(since).join(""),
  };
}

/** Whether the app's own server answers /api/health on this port. */
export async function healthAnswers(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2_000) });
    return response.ok && (await response.json().catch(() => null))?.app === "openmausbot";
  } catch {
    return false;
  }
}

/** Wait until the app reports its server ready and that port answers. With
 * no server.log at all, any of the app's ports answering counts. */
export async function waitForServer({ readLog, health, running, launchedAt, now = Date.now, sleep, ceilingMs = READY_CEILING_MS }) {
  while (now() - launchedAt < ceilingMs) {
    await sleep(1_000);
    const log = readLog();
    const ready = [...log.matchAll(/server ready pid=(\d+) port=(\d+)/g)].at(-1);
    if (ready && await health(Number(ready[2]))) return { ready: { port: Number(ready[2]), via: "server.log and /api/health" } };
    if (!log) {
      for (const port of SERVER_PORTS) if (await health(port)) return { ready: { port, via: "/api/health; no server.log found" } };
    }
    if ((log.match(PORT_GAVE_UP) ?? []).length >= 2 * SERVER_PORTS.length || /refusing to start a sibling server/.test(log)) {
      return { failure: "the app gave up starting its server on every port" };
    }
    if (now() - launchedAt > 10_000 && !running()) return { failure: "Atomic.exe is no longer running" };
  }
  return { failure: `no server ready within ${Math.round(ceilingMs / 1000)} s (the app's own budget is ${Math.round(APP_BOOT_BUDGET_MS / 1000)} s)` };
}
