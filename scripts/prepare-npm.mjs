// Stage a pinned copy of npm for the desktop app, so Atomic can install
// Claude Code, Codex and OpenCode on a Mac that has never had Node.js.
//
// How the bundle works (docs/chibitek/bundled-node.md has the full story):
// - Node itself is not shipped. The desktop app already runs its server on
//   Electron's own Node through ELECTRON_RUN_AS_NODE, so the same executable
//   runs npm. Electron 43 carries Node 24.18, which npm 12 supports.
// - npm is pure JavaScript with its dependencies bundled inside its own
//   tarball, so one verified tarball is the whole thing. The tarball ITSELF
//   is what ships: dist-native/npm/npm-<version>.tgz, copied by
//   electron-builder to Resources/npm. The server extracts it on first use
//   (server/bundled-npm.ts). Shipping the unpacked folder lost npm's own
//   node_modules (electron-builder drops nested node_modules from
//   extraResources), and npm could not start on Mac 0.1.121 or Windows 0.1.122.
//
// The tarball comes from the official npm registry and is checked against
// the registry's published SHA-512 integrity before it is staged. A staged
// copy is reused only when its bytes still match.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BUNDLED_NPM_INTEGRITY, BUNDLED_NPM_VERSION, bundledNpmArchiveName } from "../server/bundled-npm.ts";

export const NPM_VERSION = BUNDLED_NPM_VERSION;
export const NPM_INTEGRITY = BUNDLED_NPM_INTEGRITY;
export const NPM_ARCHIVE = bundledNpmArchiveName(NPM_VERSION);
export const NPM_TARBALL_URL = `https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz`;
/** npm 12's own engines field; Electron's Node must satisfy it. */
export const NPM_NODE_RANGE = "^22.22.2 || ^24.15.0 || >=26.0.0";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Throws unless `bytes` match an SRI string like `sha512-…`. */
export function verifyIntegrity(bytes, integrity = NPM_INTEGRITY) {
  const match = /^(sha512)-([A-Za-z0-9+/=]+)$/.exec(integrity);
  if (!match) throw new Error(`unsupported integrity format: ${integrity}`);
  const actual = createHash(match[1]).update(bytes).digest("base64");
  if (actual !== match[2]) {
    throw new Error(`npm ${NPM_VERSION} tarball failed SHA-512 verification (expected ${match[2]}, received ${actual})`);
  }
  return true;
}

/** True when `version` (like "24.18.1" or "v24.18.1") meets npm 12's engines range. */
export function nodeSupportsNpm(version) {
  const [major, minor] = String(version).replace(/^v/, "").split(".").map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  if (major >= 26) return true;
  if (major === 24) return minor >= 15;
  if (major === 22) return minor >= 22;
  return false;
}

export async function downloadTarball(url = NPM_TARBALL_URL, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
      if (!new URL(response.url || url).protocol.startsWith("https")) throw new Error("npm tarball was not served over https");
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
  throw lastError;
}

/** True when `file` holds exactly the pinned tarball. */
export function stagedArchiveValid(file) {
  try {
    return verifyIntegrity(readFileSync(file));
  } catch {
    return false;
  }
}

export async function prepareNpm({ root = ROOT, download = downloadTarball } = {}) {
  const target = join(root, "dist-native", "npm");
  const archive = join(target, NPM_ARCHIVE);
  if (stagedArchiveValid(archive)) {
    console.log(`npm ${NPM_VERSION} archive already staged at ${archive}`);
    return archive;
  }
  const bytes = await download();
  verifyIntegrity(bytes);
  // Only the archive ships; clear any older unpacked copy or other version.
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  writeFileSync(archive, bytes);
  if (readdirSync(target).length !== 1) throw new Error(`${target} should hold only ${NPM_ARCHIVE}`);
  console.log(`staged npm ${NPM_VERSION} archive at ${archive}`);
  return archive;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  prepareNpm().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
