import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe.skipIf(process.platform === "win32")("test setup", () => {
  it("shadows the real Atomic Engine so test servers never start its Nexus and Mochii sign-ins", () => {
    const run = spawnSync("atomic", ["acp"], { env: { PATH: process.env.PATH }, encoding: "utf8" });
    expect(run.status).toBe(127);
    expect(process.env.ATOMIC_BUNDLED_DEFAULTS).toBe("0");
  });
});
