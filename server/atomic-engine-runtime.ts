// Atomic Engine, installed by Atomic itself on every OS: the pinned package
// from server/atomic-engine-release.ts is downloaded from Atomic's update
// feed, checked against its size and SHA-512, unpacked with the system's own
// `tar`, moved into place under <data>/tools/atomic-engine/<version>, started
// once there (`--version`), and only then marked installed. The same code runs on macOS and
// Windows; nothing is installed system-wide and no WSL is involved.
//
// It runs as `<its python> -m hermes_cli.main acp`, the same entry point the
// `atomic` command calls, so the engine's home (~/.atomic) and behaviour are
// identical to a source install. A person's own `atomic` on PATH (Chibitek
// engineers' checkouts) still wins over the managed copy.
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { atomicEngineAsset, type AtomicEngineAsset } from "./atomic-engine-release.ts";
import { DATA_DIR } from "./config.ts";
import { promoteDirectory, removeDirectoryQuietly } from "./install-promote.ts";
import { execFileCommandAsync } from "./procs.ts";

export const ATOMIC_ENGINE_MODULE_ARGS = ["-m", "hermes_cli.main"] as const;
const MARKER = ".atomic-engine-installed";

export interface ManagedAtomicEngine {
  version: string;
  root: string;
  python: string;
}

export class AtomicEngineInstallError extends Error {
  readonly reason: "unsupported" | "download" | "verify" | "install";
  constructor(reason: "unsupported" | "download" | "verify" | "install", message: string) {
    super(message);
    this.reason = reason;
  }
}

export function atomicEngineHome(baseDir: string = DATA_DIR): string {
  return join(baseDir, "tools", "atomic-engine");
}

export function atomicEnginePython(root: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? join(root, "atomic-engine", "python", "python.exe") : join(root, "atomic-engine", "python", "bin", "python3");
}

/** Bundled engine inside the desktop resources (offline install). */
export function bundledAtomicEngine(
  resourcesPath?: string,
  platform: NodeJS.Platform = process.platform,
): ManagedAtomicEngine | null {
  const base = resourcesPath ?? process.env.OMB_RESOURCES_PATH ?? "";
  if (!base) return null;
  // Resources layout: resources/atomic-engine holds the unpacked tree,
  // and resources/atomic-cli/atomic is the launcher sibling.
  const candidates = [
    join(base, "atomic-engine"),
    join(base, "atomic-engine", "atomic-engine"),
  ];
  for (const root of candidates) {
    const python = atomicEnginePython(root, platform);
    if (existsSync(python)) {
      // version from VERSION file or unknown
      let version = "bundled";
      try {
        version = readFileSync(join(root, "VERSION"), "utf8").trim().split("\n")[0] || version;
      } catch {}
      return { version, root, python };
    }
  }
  return null;
}

/** Prefer bundled engine, else managed download. */
export function resolvedAtomicEngine(
  baseDir: string = DATA_DIR,
  resourcesPath?: string,
): ManagedAtomicEngine | null {
  return bundledAtomicEngine(resourcesPath) ?? managedAtomicEngine(baseDir);
}

/** The managed install of the pinned version, when it is complete. */
export function managedAtomicEngine(
  baseDir: string = DATA_DIR,
  asset: AtomicEngineAsset | null = atomicEngineAsset(),
  platform: NodeJS.Platform = process.platform,
): ManagedAtomicEngine | null {
  if (!asset) return null;
  const root = join(atomicEngineHome(baseDir), asset.version);
  try {
    if (readFileSync(join(root, MARKER), "utf8").trim() !== asset.sha512) return null;
  } catch {
    return null;
  }
  const python = atomicEnginePython(root, platform);
  return existsSync(python) ? { version: asset.version, root, python } : null;
}

/** Windows ships bsdtar as System32\tar.exe; name it so a stray tar on PATH never runs. */
function systemTar(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return "/usr/bin/tar";
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  return join(systemRoot, "System32", "tar.exe");
}

export interface AtomicEngineInstallOptions {
  baseDir?: string;
  asset?: AtomicEngineAsset | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: { phase: "downloading" | "verifying" | "installing" | "checking"; received?: number; total?: number }) => void;
}

async function download(asset: AtomicEngineAsset, file: string, options: AtomicEngineInstallOptions): Promise<void> {
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(asset.url, { redirect: "follow", signal: options.signal ?? AbortSignal.timeout(30 * 60_000) });
  } catch (error) {
    throw new AtomicEngineInstallError("download", `Could not download Atomic Engine: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok || !response.body) throw new AtomicEngineInstallError("download", `Could not download Atomic Engine: HTTP ${response.status}`);
  const hash = createHash("sha512");
  let received = 0;
  let lastReport = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      // never write more than the pin says the archive is
      if (received > asset.bytes) return done(new AtomicEngineInstallError("verify", "The Atomic Engine download is larger than expected"));
      hash.update(chunk);
      if (received - lastReport > 1 << 20 || received === asset.bytes) {
        lastReport = received;
        options.onProgress?.({ phase: "downloading", received, total: asset.bytes });
      }
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), meter, createWriteStream(file));
  } catch (error) {
    if (error instanceof AtomicEngineInstallError) throw error;
    throw new AtomicEngineInstallError("download", `Could not download Atomic Engine: ${error instanceof Error ? error.message : String(error)}`);
  }
  options.onProgress?.({ phase: "verifying" });
  if (received !== asset.bytes || hash.digest("hex") !== asset.sha512) {
    throw new AtomicEngineInstallError("verify", "The Atomic Engine download did not match its checksum, so it was not installed");
  }
}

async function installOnce(options: AtomicEngineInstallOptions): Promise<ManagedAtomicEngine> {
  const asset = options.asset === undefined ? atomicEngineAsset() : options.asset;
  if (!asset) throw new AtomicEngineInstallError("unsupported", "Atomic Engine is not available for this computer yet");
  const baseDir = options.baseDir ?? DATA_DIR;
  const existing = managedAtomicEngine(baseDir, asset);
  if (existing) return existing;
  const home = atomicEngineHome(baseDir);
  mkdirSync(home, { recursive: true });
  const id = randomUUID();
  const archive = join(home, `.download-${id}.tar.gz`);
  const staging = join(home, `.staging-${id}`);
  try {
    await download(asset, archive, options);
    options.onProgress?.({ phase: "installing" });
    mkdirSync(staging, { recursive: true });
    try {
      await execFileCommandAsync(systemTar(), ["-xzf", archive, "-C", staging], { timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 });
    } catch (error) {
      throw new AtomicEngineInstallError("install", `Could not unpack Atomic Engine: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!existsSync(atomicEnginePython(staging))) throw new AtomicEngineInstallError("install", "The Atomic Engine package has no Python runtime for this computer");
    // Move it into place first, then start it once from there, and only then
    // write the marker that makes it "installed". Starting it in the staging
    // folder and renaming afterwards fails on Windows (EPERM) while the
    // antivirus is still scanning the Python it just ran. Without the marker
    // the folder is never used, and a failed check removes it.
    const root = join(home, asset.version);
    rmSync(root, { recursive: true, force: true });
    await promoteDirectory(staging, root);
    const python = atomicEnginePython(root);
    options.onProgress?.({ phase: "checking" });
    try {
      await execFileCommandAsync(python, [...ATOMIC_ENGINE_MODULE_ARGS, "--version"], { timeout: 120_000, maxBuffer: 1024 * 1024 });
    } catch (error) {
      await removeDirectoryQuietly(root, "Atomic Engine has no install marker there, so it is not used");
      throw new AtomicEngineInstallError("install", `Atomic Engine did not start after installing: ${error instanceof Error ? error.message : String(error)}`);
    }
    writeFileSync(join(root, MARKER), `${asset.sha512}\n`);
    // Older versions are no longer used by anything.
    for (const name of readdirSync(home)) {
      if (name !== asset.version && !name.startsWith(".")) rmSync(join(home, name), { recursive: true, force: true });
    }
    const installed = managedAtomicEngine(baseDir, asset);
    if (!installed) throw new AtomicEngineInstallError("install", "Atomic Engine did not install completely");
    return installed;
  } finally {
    rmSync(archive, { force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}

const running = new Map<string, Promise<ManagedAtomicEngine>>();

/** Install (or find) the pinned Atomic Engine. Concurrent callers share one run. */
export function installAtomicEngine(options: AtomicEngineInstallOptions = {}): Promise<ManagedAtomicEngine> {
  const key = atomicEngineHome(options.baseDir);
  const current = running.get(key);
  if (current) return current;
  const run = installOnce(options).finally(() => running.delete(key));
  running.set(key, run);
  return run;
}
