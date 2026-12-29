import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { releaseIdleThread } from "./release-idle-thread.ts";

it("waits for an idle provider to exit before releasing its folder", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await once(child, "spawn");
  try {
    await releaseIdleThread("thread", child, false, () => { child.kill(); });
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(child.listenerCount("close")).toBe(0);
  } finally { child.kill(); }
});

it("does not close a provider while its turn is running", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await once(child, "spawn");
  let closed = false;
  try {
    await releaseIdleThread("thread", child, true, () => { closed = true; child.kill(); });
    expect(closed).toBe(false);
    expect(child.killed).toBe(false);
  } finally { const exited = once(child, "close"); child.kill(); await exited; }
});
