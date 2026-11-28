// macOS Local VM selection and startup, with an isolated command runner.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { containerRuntimeStatus, ensureContainerRuntime, type CommandRunner } from "./container-computer.ts";

function engine(options: { installed?: boolean; running?: boolean; fresh?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  let up = options.running ?? false;
  let fail = options.fail ?? false;
  const run: CommandRunner = async (command, args) => {
    const key = [command, ...args].join(" ");
    calls.push(key);
    if (command === "/usr/bin/which") {
      if (args[0] === "podman" && options.installed === false) throw new Error("missing");
      return { stdout: `/usr/local/bin/${args[0]}` };
    }
    if (command === "docker") return { stdout: "29" };
    if (command !== "podman") throw new Error(`Unexpected: ${key}`);
    if (args[0] === "info") {
      if (!up) throw new Error("not answering");
      return { stdout: "{}" };
    }
    if (args[1] === "list") return { stdout: options.fresh ? "[]" : JSON.stringify([{ Name: "podman-machine-default", Running: up }]) };
    if (args[1] === "init") return { stdout: "" };
    if (args[1] === "start") {
      if (fail) throw new Error("start failed");
      up = true;
      return { stdout: "" };
    }
    throw new Error(`Unexpected: ${key}`);
  };
  return { run, calls, retry: () => { fail = false; } };
}

describe("macOS Podman runtime", () => {
  it.each([true, false])("stays on Podman with Docker installed, Podman running=%s", async (running) => {
    const fake = engine({ running });
    expect(await containerRuntimeStatus(fake.run, "darwin")).toEqual({ runtime: "podman", available: ["podman"], daemonUp: running });
    expect(fake.calls.some(call => /docker|colima|container/.test(call))).toBe(false);
  });
  it("does not select Docker or install anything when Podman is missing", async () => {
    const fake = engine({ installed: false });
    const result = await ensureContainerRuntime({ runner: fake.run, platform: "darwin" });
    expect(result.status.runtime).toBeNull();
    expect(result.started).toBeNull();
    expect(fake.calls.every(call => call.startsWith("/usr/bin/which"))).toBe(true);
  });
  it("starts installed-but-stopped Podman without changing other runtimes", async () => {
    const fake = engine();
    expect(await ensureContainerRuntime({ runner: fake.run, platform: "darwin" })).toMatchObject({ started: "Podman", error: null, status: { daemonUp: true } });
    expect(fake.calls).toContain("podman machine start podman-machine-default");
    expect(fake.calls.some(call => /docker|colima|remove|rm |stop/.test(call))).toBe(false);
  });
  it("creates the first machine when none exists", async () => {
    const fake = engine({ fresh: true });
    expect((await ensureContainerRuntime({ runner: fake.run, platform: "darwin" })).status.daemonUp).toBe(true);
    expect(fake.calls).toContain("podman machine init");
  });
  it("reports start failure and allows a later retry", async () => {
    const fake = engine({ fail: true });
    expect(await ensureContainerRuntime({ runner: fake.run, platform: "darwin" })).toMatchObject({ status: { daemonUp: false }, error: expect.stringContaining("start failed") });
    fake.retry();
    expect(await ensureContainerRuntime({ runner: fake.run, platform: "darwin" })).toMatchObject({ status: { daemonUp: true }, error: null });
  });
  it("shares one attempt between concurrent callers", async () => {
    const fake = engine();
    const options = { runner: fake.run, platform: "darwin" as const };
    const [a, b] = await Promise.all([ensureContainerRuntime(options), ensureContainerRuntime(options)]);
    expect(a).toBe(b);
    expect(fake.calls.filter(call => call === "podman machine start podman-machine-default")).toHaveLength(1);
  });
  it.each(["linux", "win32"] as const)("does not auto-start another platform's engine: %s", async (platform) => {
    const fake = engine();
    await ensureContainerRuntime({ runner: fake.run, platform });
    expect(fake.calls.some(call => call.includes("machine") || call.includes("colima"))).toBe(false);
  });
  it("does not start a running machine", async () => {
    const fake = engine({ running: true });
    expect((await ensureContainerRuntime({ runner: fake.run, platform: "darwin" })).started).toBeNull();
    expect(fake.calls.some(call => call.includes("machine"))).toBe(false);
  });
});

describe("no shipped code launches Docker Desktop", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(name) && !/\.test\.|\.e2e\./.test(name) ? [path] : [];
  });
  it("has no `open -a Docker`, Docker.app path, com.docker.docker or Docker Desktop.exe launcher", () => {
    const offenders = ["server", "electron", "src"].flatMap((dir) => sources(join(root, dir)))
      .filter((path) => /open -a Docker|["'`]-a["'`],\s*["'`]Docker["'`]|Docker\.app|com\.docker\.docker|Docker Desktop\.exe/.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });
});
