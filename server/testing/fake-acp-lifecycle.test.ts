// No spawned process outlives its test. CI runners collected fake-acp-cli.ts
// processes days old: a test server puts each CLI it spawns in a process
// group of its own (procs.ts), so stopping the server never reached them,
// and a fake in a hang mode then ran forever. These pin the three fixes:
// the fake exits once its driver is gone, waitForExit ends a child's whole
// tree, and the setup.ts reaper finds anything a test file left behind.
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { waitForExit } from "./cleanup.ts";
import { descendantsOf, leftoverTestProcesses, listProcesses, reap, REPO_ROOT, stillRunning, type ProcessInfo } from "./process-tree.ts";

const FAKE_ACP = join(dirname(fileURLToPath(import.meta.url)), "fake-acp-cli.ts");
const posixOnly = describe.skipIf(process.platform === "win32");
const INITIALIZE = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`;

const spawned: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolve once `check` holds, or fail after `ms`. */
async function eventually(check: () => boolean, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** A node process that starts `script` in a group of its own (as spawnCli
 * does) and prints the grandchild's pid. Its stdin is handed to the
 * grandchild, so the test, not the middle process, holds that pipe open. */
async function middleman(script: string[], env: NodeJS.ProcessEnv = {}): Promise<{ middle: ChildProcess; grandchild: ProcessInfo }> {
  const launcher = `
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ${JSON.stringify(script)}, { detached: true, stdio: ["inherit", "ignore", "ignore"], env: { ...process.env, ...${JSON.stringify(env)} } });
    console.log(child.pid);
    setInterval(() => {}, 1000);
  `;
  const middle = spawn(process.execPath, ["-e", launcher], { stdio: ["pipe", "pipe", "inherit"] });
  spawned.push(middle);
  const pid = await new Promise<number>((resolve, reject) => {
    middle.stdout!.once("data", (chunk) => resolve(Number(String(chunk).trim())));
    middle.once("exit", () => reject(new Error("middleman exited early")));
  });
  await eventually(() => listProcesses().some((info) => info.pid === pid && info.command.length > 0), "the grandchild to start");
  return { middle, grandchild: listProcesses().find((info) => info.pid === pid)! };
}

afterEach(async () => {
  for (const child of spawned.splice(0)) await waitForExit(child, { signal: "SIGKILL", graceMs: 1_000 });
});

posixOnly("spawned processes do not outlive their test", () => {
  it("a hanging fake ACP agent exits once its stdin closes", async () => {
    const fake = spawn(process.execPath, [FAKE_ACP], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, FAKE_ACP_MODE: "hang-initialize" } });
    spawned.push(fake);
    fake.stdin!.write(INITIALIZE);
    await sleep(300);
    expect(fake.exitCode).toBeNull();
    fake.stdin!.end();
    await eventually(() => fake.exitCode !== null, "the fake to exit after stdin EOF");
    expect(fake.exitCode).toBe(0);
  });

  it("a fake in its own process group exits when its parent is SIGKILLed, even with stdin still open", async () => {
    const { middle, grandchild } = await middleman([FAKE_ACP], { FAKE_ACP_MODE: "hang-initialize" });
    middle.stdin!.write(INITIALIZE);
    await sleep(300);
    expect(stillRunning([grandchild])).toHaveLength(1);
    middle.kill("SIGKILL");
    // stdin is still held open by this test, so only the parent check can end it
    await eventually(() => stillRunning([grandchild]).length === 0, "the orphaned fake to exit");
  });

  it("waitForExit ends a child's descendants, even ones in a process group of their own", async () => {
    const { middle, grandchild } = await middleman(["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"]);
    expect(descendantsOf(middle.pid!).map((info) => info.pid)).toContain(grandchild.pid);
    await waitForExit(middle, { signal: "SIGTERM", graceMs: 1_000 });
    expect(stillRunning([grandchild])).toEqual([]);
  });

  it("the setup reaper finds a leftover process from this checkout and ends it", async () => {
    const marker = join(REPO_ROOT, "server", "testing", "leftover-marker");
    const leftover = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", marker], { stdio: "ignore" });
    spawned.push(leftover);
    await eventually(() => leftoverTestProcesses().some((info) => info.pid === leftover.pid), "the leftover to be listed");
    const found = leftoverTestProcesses().filter((info) => info.pid === leftover.pid);
    expect(await reap(found, 1_000)).toEqual([]);
    await eventually(() => leftover.exitCode !== null || leftover.signalCode !== null, "the leftover to exit");
  });

  it("only orphaned fakes from this checkout count as leftovers, never another live run's", () => {
    const fake = join(REPO_ROOT, "server", "testing", "fake-acp-cli.ts");
    const table: ProcessInfo[] = [
      { pid: 10, ppid: 1, command: `node ${fake}` }, // orphaned: adopted by init
      { pid: 11, ppid: 500, command: `node ${fake}` }, // adopted by a subreaper
      { pid: 500, ppid: 1, command: "/lib/systemd/systemd --user" },
      { pid: 600, ppid: 1, command: `node ${REPO_ROOT}/node_modules/vitest/vitest.mjs` }, // another run
      { pid: 12, ppid: 600, command: `node ${fake}` }, // that run's live fake
      { pid: 13, ppid: 1, command: "node /elsewhere/server/testing/fake-acp-cli.ts" }, // another checkout
      { pid: 700, ppid: 1, command: "node worker" }, // this worker
      { pid: 14, ppid: 700, command: `node ${REPO_ROOT}/server/index.ts` },
      { pid: 15, ppid: 14, command: `node ${fake}` },
      { pid: 16, ppid: 700, command: `node ${REPO_ROOT}/node_modules/esbuild/bin/esbuild --service` },
    ];
    expect(leftoverTestProcesses(700, REPO_ROOT, table).map((info) => info.pid).sort((a, b) => a - b)).toEqual([10, 11, 14, 15]);
  });

  it("nothing this file spawned is still running", () => {
    // afterEach has run for every test above. (Orphans from some earlier run
    // are the setup.ts reaper's job, not this file's.)
    expect(descendantsOf(process.pid).filter((info) => info.command.includes(REPO_ROOT) && !info.command.includes("node_modules"))).toEqual([]);
  });
});
