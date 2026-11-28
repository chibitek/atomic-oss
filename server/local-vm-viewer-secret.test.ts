import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  BASE_IMAGE_DIGEST, BASE_IMAGE_LABEL, CUA_DRIVER_VERSION, DRIVER_LABEL, IMAGE, IMAGE_LAYER_LABEL,
  IMAGE_LAYER_VERSION, MANAGED_LABEL, containerComputerAction, containerRunArgs, perBotLocalVmTarget,
  type CommandRunner,
} from "./container-computer.ts";
import { viewerSecretToEnv } from "./local-vm-run.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Local VM viewer password", () => {
  it.each(["docker", "podman"] as const)("moves the password from %s argv into the environment", (runtime) => {
    const launch = viewerSecretToEnv(runtime, containerRunArgs(runtime, "s3cretPw"));
    expect(launch.args.join(" ")).not.toContain("s3cretPw");
    expect(launch.args[launch.args.indexOf("-e") + 1]).toBe("VNC_PW");
    expect(launch.env).toEqual({ VNC_PW: "s3cretPw" });
  });

  it("starts the Local VM without the password on the command line", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "omb-local-vm-secret-"));
    dirs.push(workspaceDir);
    const target = { ...perBotLocalVmTarget("bot-a"), workspaceDir };
    const image = JSON.stringify([{ Id: "sha256:managed-image-id", Config: { Labels: {
      [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION, [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
    } } }]);
    const answers: Record<string, string> = {
      "/usr/bin/which docker": "docker\n",
      "docker info --format {{.ServerVersion}}": "29.0.0\n",
      [`docker image inspect ${IMAGE}`]: image,
    };
    const launches: Array<{ args: string[]; env?: Record<string, string> }> = [];
    const runner: CommandRunner = async (command, args, _timeout, env) => {
      if (command === "docker" && args[0] === "run") {
        launches.push({ args, env });
        return { stdout: "" };
      }
      const answer = answers[[command, ...args].join(" ")];
      if (answer === undefined) throw new Error(`not installed or not found: ${command}`);
      return { stdout: answer };
    };

    await containerComputerAction("run", runner, "linux", target);

    expect(launches).toHaveLength(1);
    const password = launches[0]!.env?.VNC_PW;
    expect(password).toMatch(/^[\w-]{8}$/);
    expect(launches[0]!.args.join(" ")).not.toContain(password!);
    expect(launches[0]!.args).not.toContainEqual(expect.stringMatching(/^VNC_PW=/));
  });
});
