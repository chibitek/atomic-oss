import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import {
  BASE_IMAGE_DIGEST,
  BASE_IMAGE_LABEL,
  CUA_DRIVER_VERSION,
  DRIVER_LABEL,
  IMAGE,
  IMAGE_LAYER_LABEL,
  IMAGE_LAYER_VERSION,
  MANAGED_LABEL,
  VM_WORKSPACE_GUEST,
  WORKSPACE_LABEL,
  containerComputerAction,
  containerComputerStatus,
  perBotLocalVmTarget,
  setupCommands,
  sharedLocalVmTarget,
  type CommandRunner,
  type LocalVmTarget,
} from "./container-computer.ts";
import { localVmWorkspaceExists } from "./local-vm-inventory.ts";

// Docker/Colima desktops made before Atomic used only Podman on Macs. These
// tests prove the Podman ones can neither reach their files nor their port.
const BOTS = ["bot-a", "bot-b", "bot-podman-shared", "shared"];
const older = (): LocalVmTarget[] => [sharedLocalVmTarget("linux"), ...BOTS.map((id) => perBotLocalVmTarget(id, "linux"))];
const podman = (): LocalVmTarget[] => [sharedLocalVmTarget("darwin"), ...BOTS.map((id) => perBotLocalVmTarget(id, "darwin"))];
const nested = (a: string, b: string) => {
  const path = relative(resolve(a), resolve(b));
  return path === "" || (!path.startsWith("..") && !path.startsWith(sep));
};

function podmanMac(inspect: Record<string, string | Error>) {
  const calls: string[][] = [];
  const run: CommandRunner = async (command, args) => {
    calls.push([command, ...args]);
    const key = [command, ...args].join(" ");
    if (key === "/usr/bin/which podman") return { stdout: "/opt/homebrew/bin/podman\n" };
    if (key === "podman info --format json") return { stdout: '{"host":{"arch":"arm64"}}\n' };
    if (key === `podman image inspect ${IMAGE}`) {
      const Labels = { [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION, [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION };
      return { stdout: JSON.stringify([{ Id: "sha256:managed-image-id", Config: { Labels } }]) };
    }
    if (args[0] === "run") return { stdout: "container-id\n" };
    const response = inspect[key];
    if (typeof response === "string") return { stdout: response };
    throw response ?? new Error(`unexpected command: ${key}`);
  };
  return { calls, run };
}

describe("Podman on macOS beside older Docker or Colima desktops", () => {
  it("never shares a workspace folder or container name with an older desktop", () => {
    for (const fresh of podman()) {
      for (const old of older()) {
        expect(nested(fresh.workspaceDir, old.workspaceDir), `${fresh.workspaceDir} vs ${old.workspaceDir}`).toBe(false);
        expect(nested(old.workspaceDir, fresh.workspaceDir), `${old.workspaceDir} vs ${fresh.workspaceDir}`).toBe(false);
        expect(fresh.containerName).not.toBe(old.containerName);
      }
    }
    const dirs = podman().map((target) => target.workspaceDir);
    expect(new Set(dirs).size).toBe(dirs.length);
    // Leases and per-bot routing keep their identity across the layout change.
    expect(podman().map((target) => target.key)).toEqual(older().map((target) => target.key));
    for (const run of podman().map((target) => setupCommands("podman", "darwin", target).run ?? "")) {
      expect(older().some((old) => run.includes(`source=${old.workspaceDir},`))).toBe(false);
    }
  });

  it("keeps the layout and port 6080 everywhere except macOS", () => {
    for (const platform of ["linux", "win32"] as const) {
      expect(sharedLocalVmTarget(platform)).toEqual({ key: "shared", containerName: "openmausbot-computer", workspaceDir: join(DATA_DIR, "vm-home"), viewerPort: 6080, label: "shared" });
      expect(perBotLocalVmTarget("bot-a", platform).workspaceDir).toBe(perBotLocalVmTarget("bot-a", "linux").workspaceDir);
      expect(setupCommands("podman", platform).run).toContain("-p 127.0.0.1:6080:6901");
    }
  });

  // Runs before the port test, which creates the Podman shared folder.
  it("starts the Podman desktop empty and leaves an older desktop's files intact", async () => {
    // Only ever a throwaway folder, never a real Atomic data directory.
    mkdirSync(DATA_DIR, { recursive: true });
    expect(realpathSync(DATA_DIR).startsWith(realpathSync(tmpdir()))).toBe(true);
    const sentinels = older().map((old) => {
      mkdirSync(old.workspaceDir, { recursive: true });
      const file = join(old.workspaceDir, "older-desktop-sentinel.txt");
      writeFileSync(file, `kept ${old.key}`);
      return { file, text: `kept ${old.key}` };
    });
    // An older desktop's folders alone must not count as a Podman setup.
    expect(localVmWorkspaceExists(DATA_DIR, sharedLocalVmTarget("darwin").workspaceDir, "darwin")).toBe(false);

    for (const target of podman()) {
      const fake = podmanMac({ [`podman inspect ${target.containerName}`]: new Error("no such container") });
      await containerComputerAction("run", fake.run, "darwin", target);
      expect(existsSync(target.workspaceDir)).toBe(true);
      expect(readdirSync(target.workspaceDir)).toEqual([]);
    }
    for (const { file, text } of sentinels) expect(readFileSync(file, "utf8")).toBe(text);
    expect(localVmWorkspaceExists(DATA_DIR, sharedLocalVmTarget("darwin").workspaceDir, "darwin")).toBe(true);
  });
  it("lets an older shared desktop keep port 6080 while the Podman one gets its own", async () => {
    // Stand in for the older desktop: hold 6080 if nothing else already does.
    const old: Server = createServer();
    old.listen(6080, "127.0.0.1");
    const held = await new Promise<boolean>((done) => {
      old.once("listening", () => done(true));
      old.once("error", () => done(false)); // something real already holds it
    });
    try {
      const target = sharedLocalVmTarget("darwin");
      expect(target.viewerPort).toBeNull();
      const fake = podmanMac({ [`podman inspect ${target.containerName}`]: new Error("no such container") });
      await containerComputerAction("run", fake.run, "darwin", target);
      const run = fake.calls.find((call) => call[1] === "run") ?? [];
      expect(run[run.indexOf("-p") + 1]).toBe("127.0.0.1::6901");
      expect(run.join(" ")).not.toContain("6080");

      // The viewer follows the port Podman chose, never the old fixed one.
      const inspect = JSON.stringify([{ Config: { Image: IMAGE, Labels: { [MANAGED_LABEL]: "1", [WORKSPACE_LABEL]: "1" } }, State: { Running: true },
        NetworkSettings: { Ports: { "6901/tcp": [{ HostIp: "127.0.0.1", HostPort: "49321" }] } },
        Mounts: [{ Type: "bind", Source: target.workspaceDir, Destination: VM_WORKSPACE_GUEST, RW: true }] }]);
      const status = await containerComputerStatus(podmanMac({ [`podman inspect ${target.containerName}`]: inspect }).run, "darwin", target);
      expect(status.viewer_port).toBe(49321);
      expect(status.persistence).not.toBe("unsafe");
    } finally {
      if (held) old.close();
    }
  });

});
