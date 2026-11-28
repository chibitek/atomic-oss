// Download and install the two desktop apps the setup wizard offers, after
// the person clicks: Ollama (free local AI) and Podman (a separate computer
// for bots). Ollama installs on macOS, Windows and Linux; Podman on macOS.
//
// Every download is the vendor's own GitHub release asset, found through
// GitHub's release API, and is checked three ways before anything runs:
// - the final download address must be GitHub's (https);
// - its SHA-256 must match the digest GitHub publishes for that asset;
// - its Apple signature must name the vendor's Developer ID team:
//   Ollama 3MU9H2V9Y9 (codesign on the app), Podman's installer
//   Red Hat, Inc. HYSCB8KRL2 (pkgutil on the package).
// ollama.com/download redirects to the same GitHub release asset.
//
// Ollama is unpacked with ditto, moved to /Applications (or ~/Applications
// when /Applications is not writable), and opened. On Windows its signed
// OllamaSetup.exe (Authenticode signer O=Ollama Inc., the check Ollama's own
// install.ps1 makes) runs silently into %LOCALAPPDATA%\Programs\Ollama, no
// administrator needed. On Linux, where Ollama ships no signature, the
// SHA-256 alone gates the tarball, unpacked into ~/.local (no sudo, no
// service): ~/.local/bin/ollama, started as `ollama serve`. Podman's package needs an
// administrator's approval, so Atomic opens it in Apple's Installer app,
// which asks for it; nobody types a command.
import { createHash } from "node:crypto";
import { accessSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import { execFileCommand, spawnCommand } from "./procs.ts";

export type DesktopApp = "ollama" | "podman";

export interface AppInstallerSpec {
  repo: string;
  /** The release asset for this Mac's architecture, or null when there is none. */
  asset: (arch: string) => string | null;
  /** Optional reviewed maintenance release instead of the latest release. */
  releaseTag?: (arch: string) => string | undefined;
  /** Apple Developer ID team the signature must name. */
  teamId: string;
  kind: "zip-app" | "pkg";
  /** For zip-app: the .app inside the archive. */
  appName?: string;
}

export const APP_INSTALLERS: Readonly<Record<DesktopApp, AppInstallerSpec>> = Object.freeze({
  ollama: { repo: "ollama/ollama", asset: () => "Ollama-darwin.zip", teamId: "3MU9H2V9Y9", kind: "zip-app", appName: "Ollama.app" },
  podman: {
    repo: "podman-container-tools/podman",
    // Intel stays on the supported 5.8 maintenance line (through June 2027).
    // Update this reviewed pin for security releases; never resolve Intel via latest.
    asset: (arch) => arch === "arm64" ? "podman-installer-macos-arm64.pkg" : arch === "x64" ? "podman-installer-macos-amd64.pkg" : null,
    releaseTag: (arch) => arch === "x64" ? "v5.8.10" : undefined,
    teamId: "HYSCB8KRL2",
    kind: "pkg",
  },
});

const DOWNLOAD_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

export interface ReleaseAsset {
  version: string;
  name: string;
  url: string;
  sha256: string;
  bytes: number;
}

export class AppInstallError extends Error {
  readonly reason: "unsupported" | "download" | "verify" | "install" | "cancelled";
  readonly detail: string;
  // Plain fields, not parameter properties: Node's type stripping (the dev
  // server) cannot run those.
  constructor(reason: "unsupported" | "download" | "verify" | "install" | "cancelled", detail = "") {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

export interface InstallerDeps {
  fetch?: typeof fetch;
  /** Runs a macOS tool and resolves its output; rejects on a non-zero exit. */
  run?: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  arch?: string;
  platform?: NodeJS.Platform;
  /** Where apps go; /Applications by default. */
  applicationsDir?: string;
  signal?: AbortSignal;
  onProgress?: (progress: { phase: "finding" | "downloading" | "verifying" | "installing" | "starting"; received?: number; total?: number }) => void;
}

export function runTool(command: string, args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileCommand(command, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** The latest release's asset, with the SHA-256 GitHub publishes for it. */
export async function latestReleaseAsset(spec: AppInstallerSpec, arch: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<ReleaseAsset> {
  const name = spec.asset(arch);
  if (!name) throw new AppInstallError("unsupported", `No ${spec.repo} installer is published for ${arch} computers.`);
  const tag = spec.releaseTag?.(arch);
  let response: Response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${spec.repo}/releases/${tag ? `tags/${encodeURIComponent(tag)}` : "latest"}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "Atomic" },
      redirect: "follow",
      signal: signal ?? AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new AppInstallError(signal?.aborted ? "cancelled" : "download", error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) throw new AppInstallError("download", `GitHub answered ${response.status} for ${spec.repo}.`);
  const release = (await response.json()) as { tag_name?: unknown; assets?: Array<{ name?: unknown; browser_download_url?: unknown; digest?: unknown; size?: unknown }> };
  const asset = release.assets?.find((entry) => entry.name === name);
  const digest = typeof asset?.digest === "string" ? /^sha256:([a-f0-9]{64})$/.exec(asset.digest)?.[1] : undefined;
  const url = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
  if (!asset || !digest || !url.startsWith("https://github.com/") || typeof asset.size !== "number") {
    throw new AppInstallError("verify", `The ${spec.repo} release has no ${name} with a published SHA-256.`);
  }
  return { version: String(release.tag_name ?? ""), name, url, sha256: digest, bytes: asset.size };
}

/** Stream the asset to `dest`, refusing other hosts and a wrong size or hash. */
export async function downloadAsset(asset: ReleaseAsset, dest: string, deps: InstallerDeps = {}): Promise<void> {
  const fetchImpl = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(asset.url, { redirect: "follow", signal: deps.signal });
  } catch (error) {
    throw new AppInstallError(deps.signal?.aborted ? "cancelled" : "download", error instanceof Error ? error.message : String(error));
  }
  const final = new URL(response.url || asset.url);
  if (final.protocol !== "https:" || !DOWNLOAD_HOSTS.includes(final.hostname)) {
    throw new AppInstallError("verify", `The download came from ${final.origin}, not GitHub.`);
  }
  if (!response.ok || !response.body) throw new AppInstallError("download", `The download answered ${response.status}.`);
  const hash = createHash("sha256");
  let received = 0;
  let lastReport = 0;
  const counter = async function* (source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      received += chunk.byteLength;
      if (received > asset.bytes) throw new AppInstallError("verify", "The download was larger than GitHub said it would be.");
      hash.update(chunk);
      const now = Date.now();
      if (now - lastReport > 250) {
        lastReport = now;
        deps.onProgress?.({ phase: "downloading", received, total: asset.bytes });
      }
      yield chunk;
    }
  };
  try {
    await pipeline(Readable.fromWeb(response.body as never), counter, createWriteStream(dest), { signal: deps.signal });
  } catch (error) {
    if (error instanceof AppInstallError) throw error;
    throw new AppInstallError(deps.signal?.aborted ? "cancelled" : "download", error instanceof Error ? error.message : String(error));
  }
  deps.onProgress?.({ phase: "downloading", received, total: asset.bytes });
  if (received !== asset.bytes) throw new AppInstallError("verify", `The download stopped at ${received} of ${asset.bytes} bytes.`);
  const actual = hash.digest("hex");
  if (actual !== asset.sha256) throw new AppInstallError("verify", `SHA-256 mismatch: expected ${asset.sha256}, received ${actual}.`);
}

/** The app is intact and signed by `teamId` (Developer ID). */
export async function verifyAppSignature(app: string, teamId: string, run = runTool): Promise<void> {
  try {
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    const { stderr, stdout } = await run("/usr/bin/codesign", ["-dv", "--verbose=2", app]);
    if (!new RegExp(`^TeamIdentifier=${teamId}$`, "m").test(`${stdout}\n${stderr}`)) {
      throw new AppInstallError("verify", `The app is not signed by team ${teamId}.`);
    }
  } catch (error) {
    if (error instanceof AppInstallError) throw error;
    throw new AppInstallError("verify", `codesign refused the app: ${(error as { stderr?: string }).stderr ?? String(error)}`.trim());
  }
}

/** The package is signed with a Developer ID Installer certificate of `teamId`. */
export async function verifyPkgSignature(pkg: string, teamId: string, run = runTool): Promise<void> {
  let stdout: string;
  try {
    ({ stdout } = await run("/usr/sbin/pkgutil", ["--check-signature", pkg]));
  } catch (error) {
    throw new AppInstallError("verify", `pkgutil refused the package: ${(error as { stdout?: string }).stdout ?? String(error)}`.trim());
  }
  if (!new RegExp(`Developer ID Installer: .+\\(${teamId}\\)`).test(stdout) || !/Status: signed by a developer certificate issued by Apple/.test(stdout)) {
    throw new AppInstallError("verify", `The package is not signed by team ${teamId}.`);
  }
}

function writableDir(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Ollama's release asset on Windows and Linux. */
export const OLLAMA_WINDOWS_ASSET = "OllamaSetup.exe";
export const ollamaLinuxAsset = (arch: string) => (arch === "x64" ? "ollama-linux-amd64.tar.zst" : arch === "arm64" ? "ollama-linux-arm64.tar.zst" : null);

/** Where Atomic's Ollama lives off macOS: the per-user Windows install, or
 * the ~/.local unpack on Linux. */
export function ollamaBinaryHere(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  if (platform === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "Ollama", "ollama.exe");
  if (platform === "linux") return join(homedir(), ".local", "bin", "ollama");
  return null;
}

/** The Windows installer is signed by Ollama Inc. (Authenticode, valid). */
export async function verifyWindowsSignature(file: string, run = runTool): Promise<void> {
  const script = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  let stdout: string;
  try {
    ({ stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]));
  } catch (error) {
    throw new AppInstallError("verify", `Windows could not check the installer's signature: ${String(error)}`);
  }
  const [status, subject = ""] = stdout.trim().split("|");
  if (status !== "Valid" || !/(^|, )O=Ollama Inc\.(,|$)/.test(subject)) {
    throw new AppInstallError("verify", `The installer is not signed by Ollama Inc. (${status}: ${subject}).`);
  }
}

async function installOllamaWindows(deps: InstallerDeps, run: NonNullable<InstallerDeps["run"]>): Promise<{ appPath: string; version: string }> {
  const asset = await latestReleaseAsset({ ...APP_INSTALLERS.ollama, asset: () => OLLAMA_WINDOWS_ASSET }, deps.arch ?? process.arch, deps.fetch, deps.signal);
  const work = mkdtempSync(join(tmpdir(), "atomic-ollama-"));
  try {
    const setup = join(work, asset.name);
    await downloadAsset(asset, setup, deps);
    deps.onProgress?.({ phase: "verifying" });
    await verifyWindowsSignature(setup, run);
    deps.onProgress?.({ phase: "installing" });
    // Per-user install; the installer opens the Ollama app when it is done.
    await run(setup, ["/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES"]).catch((error: unknown) => {
      throw new AppInstallError("install", `The Ollama installer stopped: ${String(error)}`);
    });
    deps.onProgress?.({ phase: "starting" });
    return { appPath: ollamaBinaryHere("win32")!, version: asset.version };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function installOllamaLinux(deps: InstallerDeps, run: NonNullable<InstallerDeps["run"]>): Promise<{ appPath: string; version: string }> {
  const asset = await latestReleaseAsset({ ...APP_INSTALLERS.ollama, asset: ollamaLinuxAsset }, deps.arch ?? process.arch, deps.fetch, deps.signal);
  const work = mkdtempSync(join(tmpdir(), "atomic-ollama-"));
  try {
    const packed = join(work, asset.name);
    await downloadAsset(asset, packed, deps);
    deps.onProgress?.({ phase: "installing" });
    const tar = join(work, "ollama.tar");
    await pipeline(createReadStream(packed), createZstdDecompress(), createWriteStream(tar), { signal: deps.signal });
    rmSync(packed, { force: true });
    const prefix = join(homedir(), ".local");
    mkdirSync(prefix, { recursive: true });
    await run("tar", ["-xf", tar, "-C", prefix]).catch((error: unknown) => {
      throw new AppInstallError("install", `Could not unpack Ollama into ${prefix}: ${String(error)}`);
    });
    deps.onProgress?.({ phase: "starting" });
    startOllamaApp("linux");
    return { appPath: ollamaBinaryHere("linux")!, version: asset.version };
  } catch (error) {
    if (error instanceof AppInstallError) throw error;
    throw new AppInstallError(deps.signal?.aborted ? "cancelled" : "install", error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Start the installed Ollama the way each OS runs it: the app on macOS and
 * Windows (it starts its own server), `ollama serve` on Linux. Returns at
 * once; callers wait for it to answer. */
export function startOllamaApp(platform: NodeJS.Platform = process.platform, run = runTool): void {
  if (platform === "darwin") {
    void run("/usr/bin/open", ["-a", "Ollama"]).catch(() => undefined);
    return;
  }
  const binary = ollamaBinaryHere(platform);
  const command = platform === "win32" && binary ? join(binary, "..", "ollama app.exe") : existsSync(binary ?? "") ? binary! : "ollama";
  const child = spawnCommand(command, platform === "win32" ? [] : ["serve"], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}

/** Download, verify, install and open Ollama. Resolves with where it went. */
export async function installOllamaApp(deps: InstallerDeps = {}): Promise<{ appPath: string; version: string }> {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32" || platform === "linux") {
    deps.onProgress?.({ phase: "finding" });
    return (platform === "win32" ? installOllamaWindows : installOllamaLinux)(deps, deps.run ?? ((command, args) => runTool(command, args, 15 * 60_000)));
  }
  if (platform !== "darwin") throw new AppInstallError("unsupported", `Atomic cannot install Ollama on ${platform}.`);
  const spec = APP_INSTALLERS.ollama;
  const run = deps.run ?? runTool;
  deps.onProgress?.({ phase: "finding" });
  const asset = await latestReleaseAsset(spec, deps.arch ?? process.arch, deps.fetch, deps.signal);
  const work = mkdtempSync(join(tmpdir(), "atomic-ollama-"));
  try {
    const zip = join(work, asset.name);
    await downloadAsset(asset, zip, deps);
    deps.onProgress?.({ phase: "verifying" });
    const unpacked = join(work, "app");
    mkdirSync(unpacked);
    try {
      await run("/usr/bin/ditto", ["-x", "-k", zip, unpacked]);
    } catch (error) {
      throw new AppInstallError("install", `Could not unpack the download: ${String(error)}`);
    }
    const app = join(unpacked, spec.appName!);
    if (!existsSync(app)) throw new AppInstallError("verify", `The download has no ${spec.appName}.`);
    await verifyAppSignature(app, spec.teamId, run);
    deps.onProgress?.({ phase: "installing" });
    const system = deps.applicationsDir ?? "/Applications";
    const dir = writableDir(system) ? system : join(homedir(), "Applications");
    mkdirSync(dir, { recursive: true });
    const target = join(dir, spec.appName!);
    if (existsSync(target)) throw new AppInstallError("install", `${target} already exists.`);
    try {
      renameSync(app, target);
    } catch {
      // another volume: ditto copies with permissions and signature intact
      await run("/usr/bin/ditto", [app, target]).catch((error: unknown) => {
        throw new AppInstallError("install", `Could not move Ollama to ${dir}: ${String(error)}`);
      });
    }
    deps.onProgress?.({ phase: "starting" });
    await run("/usr/bin/open", ["-a", target]).catch(() => {
      // Installed but not opened: the wizard says to open it from Applications.
    });
    return { appPath: target, version: asset.version };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Download and verify Podman's installer, then open it in Apple's Installer.
 * Resolves once Installer has opened; the person finishes it there. */
export async function openPodmanInstaller(deps: InstallerDeps = {}): Promise<{ version: string }> {
  if ((deps.platform ?? process.platform) !== "darwin") throw new AppInstallError("unsupported", "Atomic downloads Podman for you on macOS only.");
  const spec = APP_INSTALLERS.podman;
  const run = deps.run ?? runTool;
  deps.onProgress?.({ phase: "finding" });
  const asset = await latestReleaseAsset(spec, deps.arch ?? process.arch, deps.fetch, deps.signal);
  // Kept until Installer is done with it; the OS clears its temp folder.
  const work = mkdtempSync(join(tmpdir(), "atomic-podman-"));
  const pkg = join(work, asset.name);
  try {
    await downloadAsset(asset, pkg, deps);
    deps.onProgress?.({ phase: "verifying" });
    await verifyPkgSignature(pkg, spec.teamId, run);
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
  deps.onProgress?.({ phase: "installing" });
  try {
    await run("/usr/bin/open", ["-a", "Installer", pkg]);
  } catch (error) {
    throw new AppInstallError("install", `Could not open the installer: ${String(error)}`);
  }
  return { version: asset.version };
}

/** After Podman is installed: create and start its virtual machine. The first
 * `machine init` downloads the machine image, so it gets a long timeout. */
export async function startPodmanMachine(
  podman: string,
  run: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }> = (command, args) => runTool(command, args, args[0] === "info" || args[1] === "list" ? 10_000 : 30 * 60_000),
): Promise<void> {
  try {
    // An unreadable list is not an empty list: never initialize over an error.
    const { stdout } = await run(podman, ["machine", "list", "--format", "json"]);
    const machines: unknown = JSON.parse(stdout);
    if (!Array.isArray(machines) || machines.some(machine => !machine || typeof machine.Name !== "string" || typeof machine.Running !== "boolean")) {
      throw new Error("Podman returned an unreadable machine list. Retry from Settings > Computers.");
    }
    if (!machines.length) {
      await run(podman, ["machine", "init"]);
      await run(podman, ["machine", "start"]);
    } else if (!machines.some(machine => machine.Running)) {
      // Start an existing default (or the sole machine), never a second machine
      // beside a custom setup. Ambiguity needs the person's Podman selection.
      const machine = machines.find(machine => machine.Default === true || machine.Name === "podman-machine-default") ?? (machines.length === 1 ? machines[0] : undefined);
      if (!machine) throw new Error("Choose a default machine in Podman Desktop, then retry here.");
      await run(podman, ["machine", "start", machine.Name]);
    }
    // A running flag does not prove the engine is reachable by this connection.
    await run(podman, ["info", "--format", "json"]);
  } catch (error) {
    throw new AppInstallError("install", `${(error as { stderr?: string }).stderr || String(error)}`.trim());
  }
}
