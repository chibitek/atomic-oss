// The npm Atomic ships, as ONE file: the official registry tarball, pinned by
// version and SHA-512 (scripts/prepare-npm.mjs stages it, electron-builder
// copies it to Resources/npm/npm-<version>.tgz).
//
// Why an archive and not the unpacked folder: electron-builder drops nested
// node_modules folders from extraResources, filter or not, so the unpacked
// npm shipped without its own dependencies in 0.1.121 (Mac) and 0.1.122
// (Windows) and could not start. A single file can't lose half of itself.
//
// On first use the server checks the archive against the pinned SHA-512,
// extracts it with node-tar (bundled into the server, so it works the same
// on Windows and macOS with no external tar) into
// <data>/tools/npm-runtime/<version>, checks the result, and reuses that
// folder from then on. A half-finished extraction is never used: it happens
// in a temporary folder beside the target and is renamed into place last.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as tar from "tar";

export const BUNDLED_NPM_VERSION = "12.2.0";
/** `dist.integrity` from https://registry.npmjs.org/npm/12.2.0 */
export const BUNDLED_NPM_INTEGRITY = "sha512-ZsJjKpTnlmSXOLLXiU1xDCzC4Wlok4IwZmh/aw2KUuXytU7q6qMv/cUT7MoeSf95Slwuw/lRXYefGzGCspHPNQ==";

/** The archive's name inside Resources/npm. */
export const bundledNpmArchiveName = (version: string = BUNDLED_NPM_VERSION) => `npm-${version}.tgz`;

/** What a usable npm has after extraction; the last one is what went missing. */
export const NPM_REQUIRED_FILES = Object.freeze(["package.json", "bin/npm-cli.js", "lib/cli/entry.js", "node_modules/@npmcli/config/package.json"]);

const MARKER = ".atomic-integrity";

export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

export function npmRuntimeDir(baseDir: string, version: string = BUNDLED_NPM_VERSION): string {
  return join(baseDir, "tools", "npm-runtime", version);
}

export interface BundledNpmOptions {
  /** The app's Resources folder (OMB_RESOURCES_PATH). */
  resourcesPath: string;
  /** Atomic's data folder; npm lands in <baseDir>/tools/npm-runtime/<version>. */
  baseDir: string;
  version?: string;
  integrity?: string;
}

function readIf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function packageVersion(dir: string): string | null {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

function problems(dir: string, version: string): string[] {
  const missing = NPM_REQUIRED_FILES.filter((file) => !existsSync(join(dir, file))).map((file) => `${file} is missing`);
  const found = packageVersion(dir);
  if (found !== version) missing.push(`package.json names ${found ?? "no version"}, not ${version}`);
  return missing;
}

/**
 * npm-cli.js of the extracted bundled npm, extracting it first when needed.
 * Null when this build ships no npm archive. Throws when the archive fails
 * its SHA-512 check or does not hold a complete npm of the pinned version.
 */
export function ensureBundledNpm(options: BundledNpmOptions): string | null {
  const version = options.version ?? BUNDLED_NPM_VERSION;
  const integrity = options.integrity ?? BUNDLED_NPM_INTEGRITY;
  const archive = join(options.resourcesPath, "npm", bundledNpmArchiveName(version));
  if (!existsSync(archive)) return null;
  const dir = npmRuntimeDir(options.baseDir, version);
  const cli = join(dir, "bin", "npm-cli.js");
  if (readIf(join(dir, MARKER)) === integrity && problems(dir, version).length === 0) return cli;

  const bytes = readFileSync(archive);
  if (integrityOf(bytes) !== integrity) throw new Error(`the bundled npm ${version} archive failed its SHA-512 check`);
  const parent = join(options.baseDir, "tools", "npm-runtime");
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, `.extract-${version}-`));
  try {
    // The registry tarball's single top-level folder is `package/`. The
    // bytes extracted are the bytes just verified, not a second read.
    const unpack = tar.x({ cwd: work, strip: 1, sync: true });
    unpack.end(bytes);
    const found = problems(work, version);
    if (found.length > 0) throw new Error(`the bundled npm ${version} archive is incomplete: ${found.join("; ")}`);
    writeFileSync(join(work, MARKER), integrity);
    rmSync(dir, { recursive: true, force: true });
    renameSync(work, dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return cli;
}
