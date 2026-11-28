import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APP_INSTALLERS,
  AppInstallError,
  downloadAsset,
  installOllamaApp,
  latestReleaseAsset,
  ollamaBinaryHere,
  ollamaLinuxAsset,
  openPodmanInstaller,
  startPodmanMachine,
  verifyAppSignature,
  verifyPkgSignature,
  type ReleaseAsset,
} from "./app-installers.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-app-installers-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const payload = Buffer.from("pretend this is Ollama-darwin.zip");

function respond(body: string | Buffer, url: string, init: ResponseInit = {}): Response {
  const response = new Response(typeof body === "string" ? body : new Uint8Array(body), init);
  Object.defineProperty(response, "url", { value: url });
  return response;
}

/** GitHub's release API and its download, with nothing on the network. */
function fakeGitHub(options: { asset?: string; digest?: string; downloadHost?: string; bytes?: Buffer } = {}): typeof fetch & { calls: string[] } {
  const bytes = options.bytes ?? payload;
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://api.github.com/repos/")) {
      const name = options.asset ?? "Ollama-darwin.zip";
      return respond(JSON.stringify({
        tag_name: "v0.35.0",
        assets: [{ name, size: bytes.length, digest: options.digest ?? `sha256:${sha(bytes)}`, browser_download_url: `https://github.com/ollama/ollama/releases/download/v0.35.0/${name}` }],
      }), url);
    }
    return respond(bytes, `https://${options.downloadHost ?? "release-assets.githubusercontent.com"}/x`);
  }) as typeof fetch & { calls: string[] };
  impl.calls = calls;
  return impl;
}

describe("finding the official release", () => {
  it("reads the asset and the SHA-256 GitHub publishes", async () => {
    const asset = await latestReleaseAsset(APP_INSTALLERS.ollama, "arm64", fakeGitHub());
    expect(asset).toMatchObject({ version: "v0.35.0", name: "Ollama-darwin.zip", sha256: sha(payload), bytes: payload.length });
  });

  it("refuses a release with no published digest or an unsupported architecture", async () => {
    await expect(latestReleaseAsset(APP_INSTALLERS.ollama, "arm64", fakeGitHub({ digest: "" }))).rejects.toMatchObject({ reason: "verify" });
    await expect(latestReleaseAsset(APP_INSTALLERS.podman, "ia32", fakeGitHub())).rejects.toMatchObject({ reason: "unsupported" });
  });
});

it.each(["x64", "arm64"])("resolves the reviewed Podman release lane for %s", async (arch) => {
  const name = arch === "x64" ? "podman-installer-macos-amd64.pkg" : "podman-installer-macos-arm64.pkg";
  const fetcher = fakeGitHub({ asset: name });
  expect((await latestReleaseAsset(APP_INSTALLERS.podman, arch, fetcher)).name).toBe(name);
  expect(fetcher.calls[0]).toBe(`https://api.github.com/repos/podman-container-tools/podman/releases/${arch === "x64" ? "tags/v5.8.10" : "latest"}`);
});

describe("downloading", () => {
  const asset = (bytes = payload): ReleaseAsset => ({ version: "v1", name: "a.zip", url: "https://github.com/o/r/releases/download/v1/a.zip", sha256: sha(bytes), bytes: bytes.length });

  it("streams to disk with progress and checks the hash", async () => {
    const dest = join(scratch(), "a.zip");
    const progress: number[] = [];
    await downloadAsset(asset(), dest, { fetch: fakeGitHub(), onProgress: (event) => progress.push(event.received ?? 0) });
    expect(readFileSync(dest)).toEqual(payload);
    expect(progress.at(-1)).toBe(payload.length);
  });

  it("refuses a download served from elsewhere, a wrong hash, and a short file", async () => {
    const dest = join(scratch(), "a.zip");
    await expect(downloadAsset(asset(), dest, { fetch: fakeGitHub({ downloadHost: "evil.example" }) })).rejects.toMatchObject({ reason: "verify" });
    await expect(downloadAsset({ ...asset(), sha256: "0".repeat(64) }, dest, { fetch: fakeGitHub() })).rejects.toMatchObject({ reason: "verify" });
    await expect(downloadAsset({ ...asset(), bytes: payload.length + 5 }, dest, { fetch: fakeGitHub() })).rejects.toMatchObject({ reason: "verify" });
  });
});

describe("signatures", () => {
  const ok = async () => ({ stdout: "", stderr: "Identifier=com.electron.ollama\nTeamIdentifier=3MU9H2V9Y9\n" });

  it("accepts an app signed by the vendor's team, and refuses another team or a broken signature", async () => {
    await expect(verifyAppSignature("/x/Ollama.app", "3MU9H2V9Y9", ok)).resolves.toBeUndefined();
    await expect(verifyAppSignature("/x/Ollama.app", "AAAAAAAAAA", ok)).rejects.toMatchObject({ reason: "verify" });
    const broken = async () => { throw Object.assign(new Error("exit 1"), { stderr: "a sealed resource is missing or invalid" }); };
    await expect(verifyAppSignature("/x/Ollama.app", "3MU9H2V9Y9", broken)).rejects.toMatchObject({ reason: "verify", detail: expect.stringContaining("sealed resource") });
  });

  it("accepts Red Hat's Developer ID Installer signature only", async () => {
    const signed = async () => ({ stderr: "", stdout: 'Package "p.pkg":\n   Status: signed by a developer certificate issued by Apple for distribution\n    1. Developer ID Installer: Red Hat, Inc. (HYSCB8KRL2)\n' });
    await expect(verifyPkgSignature("/x/p.pkg", "HYSCB8KRL2", signed)).resolves.toBeUndefined();
    const other = async () => ({ stderr: "", stdout: "Status: signed by a developer certificate issued by Apple for distribution\n 1. Developer ID Installer: Someone (ZZZZZZZZZZ)\n" });
    await expect(verifyPkgSignature("/x/p.pkg", "HYSCB8KRL2", other)).rejects.toMatchObject({ reason: "verify" });
    const unsigned = async () => ({ stderr: "", stdout: "Status: no signature\n" });
    await expect(verifyPkgSignature("/x/p.pkg", "HYSCB8KRL2", unsigned)).rejects.toBeInstanceOf(AppInstallError);
  });
});

describe("installing Ollama", () => {
  it("downloads, unpacks, verifies, moves to Applications and opens it", async () => {
    const apps = scratch();
    const ran: string[][] = [];
    const run = async (command: string, args: string[]) => {
      ran.push([command, ...args]);
      if (command === "/usr/bin/ditto" && args[0] === "-x") mkdirSync(join(args[3]!, "Ollama.app"), { recursive: true });
      if (command === "/usr/bin/codesign" && args[0] === "-dv") return { stdout: "", stderr: "TeamIdentifier=3MU9H2V9Y9\n" };
      return { stdout: "", stderr: "" };
    };
    const phases: string[] = [];
    const result = await installOllamaApp({ fetch: fakeGitHub(), run, platform: "darwin", arch: "arm64", applicationsDir: apps, onProgress: (event) => phases.push(event.phase) });
    expect(result).toEqual({ appPath: join(apps, "Ollama.app"), version: "v0.35.0" });
    expect(existsSync(join(apps, "Ollama.app"))).toBe(true);
    expect(ran.map((call) => call[0])).toEqual(["/usr/bin/ditto", "/usr/bin/codesign", "/usr/bin/codesign", "/usr/bin/open"]);
    expect(phases).toEqual(expect.arrayContaining(["finding", "downloading", "verifying", "installing", "starting"]));
  });

  it("installs nothing when the signature is not Ollama's", async () => {
    const apps = scratch();
    const run = async (command: string, args: string[]) => {
      if (command === "/usr/bin/ditto") mkdirSync(join(args[3]!, "Ollama.app"), { recursive: true });
      return { stdout: "", stderr: "TeamIdentifier=ZZZZZZZZZZ\n" };
    };
    await expect(installOllamaApp({ fetch: fakeGitHub(), run, platform: "darwin", arch: "arm64", applicationsDir: apps })).rejects.toMatchObject({ reason: "verify" });
    expect(existsSync(join(apps, "Ollama.app"))).toBe(false);
  });

  it("refuses a platform Ollama does not ship for", async () => {
    await expect(installOllamaApp({ platform: "freebsd" })).rejects.toMatchObject({ reason: "unsupported" });
  });
});

describe("Ollama on Windows and Linux", () => {
  const signed = "Valid|CN=Ollama Inc., O=Ollama Inc., L=Palo Alto, S=California, C=US";
  const windowsRun = (signature: string, ran: string[][]) => async (command: string, args: string[]) => {
    ran.push([command, ...args]);
    return { stdout: command === "powershell.exe" ? signature : "", stderr: "" };
  };

  it("runs Ollama's signed Windows installer silently, per user", async () => {
    const ran: string[][] = [];
    const result = await installOllamaApp({ fetch: fakeGitHub({ asset: "OllamaSetup.exe" }), run: windowsRun(signed, ran), platform: "win32", arch: "x64" });
    expect(ran[0]![0]).toBe("powershell.exe");
    expect(ran[1]!.slice(1)).toEqual(["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES"]);
    expect(ran[1]![0]).toMatch(/OllamaSetup\.exe$/);
    expect(result).toEqual({ appPath: expect.stringMatching(/Programs.Ollama.ollama\.exe$/), version: "v0.35.0" });
  });

  it("never runs a Windows installer that Ollama Inc. did not sign", async () => {
    for (const signature of ["NotSigned|", "Valid|CN=Someone Else, O=Ollama Inc. Fake", "HashMismatch|CN=Ollama Inc., O=Ollama Inc."]) {
      const ran: string[][] = [];
      await expect(installOllamaApp({ fetch: fakeGitHub({ asset: "OllamaSetup.exe" }), run: windowsRun(signature, ran), platform: "win32", arch: "x64" })).rejects.toMatchObject({ reason: "verify" });
      expect(ran.map((call) => call[0])).toEqual(["powershell.exe"]);
    }
  });

  it("picks the Linux build for the CPU and installs into ~/.local", () => {
    expect(ollamaLinuxAsset("x64")).toBe("ollama-linux-amd64.tar.zst");
    expect(ollamaLinuxAsset("arm64")).toBe("ollama-linux-arm64.tar.zst");
    expect(ollamaLinuxAsset("ia32")).toBeNull();
    expect(ollamaBinaryHere("linux")).toMatch(/\.local.bin.ollama$/);
    expect(ollamaBinaryHere("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" })).toMatch(/Programs.Ollama.ollama\.exe$/);
    expect(ollamaBinaryHere("darwin")).toBeNull();
  });
});

describe("Podman", () => {
  it("opens the verified package in Apple's Installer", async () => {
    const ran: string[][] = [];
    const run = async (command: string, args: string[]) => {
      ran.push([command, ...args]);
      if (command === "/usr/sbin/pkgutil") return { stderr: "", stdout: "Status: signed by a developer certificate issued by Apple for distribution\n 1. Developer ID Installer: Red Hat, Inc. (HYSCB8KRL2)\n" };
      return { stdout: "", stderr: "" };
    };
    await openPodmanInstaller({ fetch: fakeGitHub({ asset: "podman-installer-macos-arm64.pkg" }), run, platform: "darwin", arch: "arm64" });
    expect(ran.at(-1)!.slice(0, 3)).toEqual(["/usr/bin/open", "-a", "Installer"]);
    expect(ran.at(-1)![3]).toMatch(/podman-installer-macos-arm64\.pkg$/);
  });

  it("creates and starts the machine only when needed", async () => {
    const calls: string[] = [];
    const fresh = async (_: string, args: string[]) => {
      calls.push(args.join(" "));
      return { stdout: args[1] === "list" ? "[]" : "", stderr: "" };
    };
    await startPodmanMachine("/opt/podman/bin/podman", fresh);
    expect(calls).toEqual(["machine list --format json", "machine init", "machine start", "info --format json"]);
    calls.length = 0;
    const running = async (_: string, args: string[]) => {
      calls.push(args.join(" "));
      return { stdout: JSON.stringify([{ Name: "podman-machine-default", Running: true }]), stderr: "" };
    };
    await startPodmanMachine("/opt/podman/bin/podman", running);
    expect(calls).toEqual(["machine list --format json", "info --format json"]);
  });
});


it.each(["bad json", "{}", "[{}]"])("does not create over unreadable Podman state: %s", async (stdout) => {
  const calls: string[][] = [];
  await expect(startPodmanMachine("podman", async (_command, args) => {
    calls.push(args); return { stdout, stderr: "" };
  })).rejects.toMatchObject({ reason: "install" });
  expect(calls).toEqual([["machine", "list", "--format", "json"]]);
});
it("surfaces an unreachable running Podman connection without deleting or restarting machines", async () => {
  const calls: string[][] = [];
  await expect(startPodmanMachine("podman", async (_command, args) => {
    calls.push(args);
    if (args[0] === "info") throw new Error("connection refused");
    return { stdout: JSON.stringify([{ Name: "sample-machine", Running: true }]), stderr: "" };
  })).rejects.toMatchObject({ detail: expect.stringContaining("connection refused") });
  expect(calls).toEqual([["machine", "list", "--format", "json"], ["info", "--format", "json"]]);
});
