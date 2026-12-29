// uv, for MCP servers published on PyPI (they start with `uvx <package>`).
// Most computers have no uv, so the first PyPI server a person adds from the
// Marketplace fetches one: the official release for this computer, pinned by
// version and SHA-256, kept in <data>/tools/uv/<version>. A uv the person
// installed themselves always wins (registerFallbackPathDir puts ours last).
// uv then brings its own Python, so nothing else has to be installed.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { DATA_DIR } from "./config.ts";
import { findCliCandidates, registerFallbackPathDir } from "./env-path.ts";

export const UV_VERSION = "0.14.0";

/** Release assets and their SHA-256, from
 * https://github.com/astral-sh/uv/releases/tag/0.14.0 */
export const UV_ASSETS: Readonly<Record<string, { file: string; sha256: string }>> = Object.freeze({
  "darwin-arm64": { file: "uv-aarch64-apple-darwin.tar.gz", sha256: "9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1" },
  "darwin-x64": { file: "uv-x86_64-apple-darwin.tar.gz", sha256: "07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45" },
  "linux-arm64": { file: "uv-aarch64-unknown-linux-gnu.tar.gz", sha256: "8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef" },
  "linux-x64": { file: "uv-x86_64-unknown-linux-gnu.tar.gz", sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9" },
  "win32-arm64": { file: "uv-aarch64-pc-windows-msvc.zip", sha256: "8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404" },
  "win32-x64": { file: "uv-x86_64-pc-windows-msvc.zip", sha256: "4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f" },
});

const DOWNLOAD_TIMEOUT_MS = 180_000;
const run = promisify(execFile);

export interface UvHost {
  baseDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetch?: typeof fetch;
  /** uvx already on this computer; injectable for tests. */
  installed?: () => boolean;
  assets?: typeof UV_ASSETS;
  register?: (dir: string) => void;
}

export const uvDir = (baseDir: string = DATA_DIR) => join(baseDir, "tools", "uv", UV_VERSION);
const uvxName = (platform: NodeJS.Platform) => (platform === "win32" ? "uvx.exe" : "uvx");

/** Put a uv fetched earlier back on the PATH servers start with. */
export function registerManagedUv(host: UvHost = {}): boolean {
  const dir = uvDir(host.baseDir);
  if (!existsSync(join(dir, uvxName(host.platform ?? process.platform)))) return false;
  (host.register ?? registerFallbackPathDir)(dir);
  return true;
}

/** The system's own tar: it reads .tar.gz everywhere and .zip on Windows. */
function extractor(platform: NodeJS.Platform): string {
  return platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
}

let pending: Promise<void> | null = null;

/** Make `uvx` runnable, fetching it when this computer has none. Throws a
 * sentence for the person when it cannot. */
export function ensureUvx(host: UvHost = {}): Promise<void> {
  pending ??= install(host).finally(() => { pending = null; });
  return pending;
}

async function install(host: UvHost): Promise<void> {
  const platform = host.platform ?? process.platform;
  if ((host.installed ?? (() => findCliCandidates("uvx").length > 0))() || registerManagedUv(host)) return;
  const asset = (host.assets ?? UV_ASSETS)[`${platform}-${host.arch ?? process.arch}`];
  if (!asset) throw new Error("This server needs uv, which has no version for this computer.");
  let bytes: Buffer;
  try {
    const response = await (host.fetch ?? fetch)(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${asset.file}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch {
    throw new Error("This server runs on Python, and Atomic couldn't download what it needs (uv). Check your internet connection and try again.");
  }
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
    throw new Error("The download this server needs (uv) didn't match its published checksum, so Atomic didn't use it. Try again later.");
  }
  const dir = uvDir(host.baseDir);
  const parent = join(dir, "..");
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, ".extract-"));
  try {
    const archive = join(work, asset.file);
    const out = join(work, "out");
    mkdirSync(out);
    writeFileSync(archive, bytes);
    // The .tar.gz holds one folder; the Windows .zip holds the files directly.
    await run(extractor(platform), ["-xf", archive, "-C", out, ...(asset.file.endsWith(".zip") ? [] : ["--strip-components=1"])], { windowsHide: true });
    if (!existsSync(join(out, uvxName(platform)))) throw new Error("uvx is missing");
    rmSync(dir, { recursive: true, force: true });
    renameSync(out, dir);
  } catch {
    throw new Error("Atomic couldn't set up what this server needs (uv). Try again, or install uv yourself from docs.astral.sh/uv.");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  registerManagedUv(host);
}
