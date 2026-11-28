// The Windows install smoke's first-launch check waits on the app's own
// readiness: run 38404013120 (attempt 1) failed a healthy build because the
// check polled 8799, 8800 and 8801 for 90 s, while the app gives each of its
// ports (8799, 18799, 28799) 60 s and says which one it is ready on in
// server.log.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { APP_BOOT_BUDGET_MS, READY_CEILING_MS, appLogFiles, launchLogReader, waitForServer } from "./windows-first-launch.mjs";

/** A launch on a fake clock: `script` maps a second to the log lines the app
 * writes then; `answering` is the ports whose /api/health answers. */
function launch({ script = {}, answering = () => [], running = () => true, noLog = false }) {
  let at = 0;
  let log = "";
  return waitForServer({
    launchedAt: 0,
    now: () => at,
    sleep: async (ms) => {
      at += ms;
      for (const line of script[at / 1000] ?? []) log += `[t=${at / 1000}] ${line}\n`;
    },
    readLog: () => (noLog ? "" : log),
    health: async (port) => answering(at / 1000).includes(port),
    running: () => running(at / 1000),
  }).then((result) => ({ ...result, seconds: at / 1000 }));
}

describe("first launch readiness", () => {
  it("waits for a slow first boot past 90 s on the first port", async () => {
    const result = await launch({
      script: { 1: ["fork server/index.js port=8799"], 95: ["server ready pid=41 port=8799"] },
      answering: (t) => (t >= 95 ? [8799] : []),
    });
    expect(result).toMatchObject({ ready: { port: 8799 }, seconds: 95 });
  });

  it("follows the app to a fallback port after its first port timed out", async () => {
    const result = await launch({
      script: {
        1: ["fork server/index.js port=8799"],
        61: ["child on port 8799 did not answer /api/health within 60s", "fork server/index.js port=18799"],
        80: ["server ready pid=42 port=18799"],
      },
      answering: (t) => (t >= 80 ? [18799] : []),
    });
    expect(result).toMatchObject({ ready: { port: 18799, via: "server.log and /api/health" }, seconds: 80 });
  });

  it("does not take a ready line for readiness until that port answers", async () => {
    const result = await launch({
      script: { 5: ["server ready pid=43 port=8799"] },
      answering: (t) => (t >= 20 ? [8799] : []),
    });
    expect(result).toMatchObject({ ready: { port: 8799 }, seconds: 20 });
  });

  it("checks the app's own ports when it finds no server.log", async () => {
    const result = await launch({ noLog: true, answering: (t) => (t >= 30 ? [28799] : []) });
    expect(result).toMatchObject({ ready: { port: 28799, via: "/api/health; no server.log found" } });
  });

  it("fails as soon as the app gives up on every port, not at the ceiling", async () => {
    const gaveUp = (port) => `child on port ${port} did not answer /api/health within 60s`;
    const result = await launch({
      script: { 60: [gaveUp(8799)], 120: [gaveUp(18799)], 180: [gaveUp(28799)], 243: [gaveUp(8799)], 303: [gaveUp(18799)], 363: [gaveUp(28799)] },
    });
    expect(result.ready).toBeUndefined();
    expect(result.failure).toBe("the app gave up starting its server on every port");
    expect(result.seconds).toBe(363);
  });

  it("fails when Atomic exits before its server is ready", async () => {
    const result = await launch({ running: (t) => t < 40 });
    expect(result).toMatchObject({ failure: "Atomic.exe is no longer running", seconds: 40 });
  });

  it("fails at the ceiling when nothing ever answers, a ceiling past the app's own budget", async () => {
    expect(READY_CEILING_MS).toBeGreaterThan(APP_BOOT_BUDGET_MS);
    const result = await launch({ script: { 5: ["server ready pid=44 port=8799"] } });
    expect(result.ready).toBeUndefined();
    expect(result.failure).toMatch(/^no server ready within \d+ s/);
    expect(result.seconds * 1000).toBe(READY_CEILING_MS);
  });
});

describe("launch log reader", () => {
  let dir;
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("reads only what this launch writes, from whichever app log folder exists", () => {
    dir = mkdtempSync(join(tmpdir(), "atomic-first-launch-"));
    const logs = join(dir, "Atomic", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, "server.log"), "[earlier] server ready pid=1 port=8799\n");
    const reader = launchLogReader(appLogFiles(dir));
    expect(reader.server()).toBe("");
    appendFileSync(join(logs, "server.log"), "[now] fork server/index.js port=8799\n");
    writeFileSync(join(logs, "desktop-crashes.log"), "crash\n");
    expect(reader.server()).toBe("[now] fork server/index.js port=8799\n");
    expect(reader.crashes()).toBe("crash\n");
  });
});
