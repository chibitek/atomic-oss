import { chmod, lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { LICENSE_FILES } from "./cua-linux-release.mjs";
import {
  executableTarget,
  verifyCloudflaredExecutable,
} from "./prepare-cloudflared.mjs";
import { BROWSERLESS_TARGETS, verifyBrowserBundle } from "./prepare-browser.mjs";
import { NPM_ARCHIVE, verifyIntegrity } from "./prepare-npm.mjs";
import { signUnsignedWindowsResources } from "./sign-windows-resources.mjs";
import { NPM_REQUIRED_FILES } from "../server/bundled-npm.ts";
import { list as listTar } from "tar";

async function requireRealDirectory(directory, mode = 0o755) {
  const details = await lstat(directory);
  if (!details.isDirectory() || details.isSymbolicLink()) {
    throw new Error(`Package resource must be a real directory: ${directory}`);
  }
  if (mode !== undefined) await chmod(directory, mode);
}

async function requireRegularFile(file, mode) {
  const details = await lstat(file);
  if (!details.isFile() || details.isSymbolicLink()) {
    throw new Error(`Package resource must be a regular file: ${file}`);
  }
  if (mode !== undefined) await chmod(file, mode);
}

async function validateCloudflared(resources, platform, required) {
  const root = path.join(resources, "cloudflared");
  try {
    await lstat(root);
  } catch (error) {
    // Unit fixtures for the older CUA-only hook do not carry every packaged
    // resource. A real electron-builder context must fail closed because its
    // copier only warns when an extraResources `from` path is missing.
    if (error?.code === "ENOENT" && !required) return;
    throw error;
  }

  const unixMode = platform === "win32" ? undefined : 0o755;
  await requireRealDirectory(root, unixMode);
  const executable = path.join(root, platform === "win32" ? "cloudflared.exe" : "cloudflared");
  if (JSON.stringify(await readdir(root)) !== JSON.stringify([path.basename(executable)])) {
    throw new Error(`Unexpected entries in packaged cloudflared resource: ${root}`);
  }
  await requireRegularFile(executable, unixMode);
  const target = executableTarget(await readFile(executable));
  const allowed = {
    darwin: new Set(["darwin-arm64", "darwin-x64"]),
    linux: new Set(["linux-x64", "linux-arm64"]),
    win32: new Set(["win32-x64"]),
  }[platform];
  if (!allowed?.has(target)) {
    throw new Error(`Packaged ${platform} app contains the wrong cloudflared target: ${target}`);
  }
  verifyCloudflaredExecutable(executable, target);

  const licenses = path.join(resources, "licenses");
  await requireRealDirectory(licenses, unixMode);
  await requireRegularFile(
    path.join(licenses, "cloudflared-LICENSE.txt"),
    platform === "win32" ? undefined : 0o644,
  );
  await requireRegularFile(
    path.join(licenses, "cloudflared-README.md"),
    platform === "win32" ? undefined : 0o644,
  );
}

// electron-builder normalizes copied resource directories to 0775. That is
// unsafe for a root-owned executable path after DEB/AppImage installation, so
// repair and revalidate the exact tree after resources are copied and before
// either artifact target is assembled.
/** Resources/npm must hold only the pinned npm archive, and the archive a
 * complete npm (its own node_modules included). */
export async function verifyPackagedNpm(npmRoot) {
  const entries = await readdir(npmRoot);
  if (entries.length !== 1 || entries[0] !== NPM_ARCHIVE) {
    throw new Error(`Packaged npm folder must hold only ${NPM_ARCHIVE}, found: ${entries.join(", ") || "nothing"}`);
  }
  const archive = path.join(npmRoot, NPM_ARCHIVE);
  verifyIntegrity(await readFile(archive));
  const names = new Set();
  await listTar({ file: archive, onReadEntry: (entry) => names.add(entry.path.replace(/^package\//, "")) });
  const missing = NPM_REQUIRED_FILES.filter((file) => !names.has(file));
  if (missing.length > 0) throw new Error(`Packaged npm archive is missing ${missing.join(", ")}`);
}

/** The terminal `atomic` launcher: atomic (sh) on macOS/Linux, atomic.cmd plus its PATH helper on Windows. */
export async function verifyAtomicCli(resources, platform, required) {
  const root = path.join(resources, "atomic-cli");
  try { await lstat(root); } catch (error) {
    if (error?.code === "ENOENT" && !required) return;
    throw error;
  }
  if (platform === "win32") {
    await requireRealDirectory(root, undefined);
    for (const name of ["atomic.cmd", "atomic-path.ps1"]) await requireRegularFile(path.join(root, name));
    return;
  }
  await requireRealDirectory(root, 0o755);
  await requireRegularFile(path.join(root, "atomic"), 0o755);
}

/**
 * A bundled engine is optional: when scripts/prepare-atomic-engine.mjs staged
 * one it must be complete, otherwise the launcher uses the managed Atomic
 * Engine that Atomic installs itself (server/atomic-engine-runtime.ts).
 */
export async function verifyAtomicEngine(resources, platform) {
  const root = path.join(resources, "atomic-engine");
  try { await lstat(root); } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  const win = platform === "win32";
  await requireRealDirectory(root, win ? undefined : 0o755);
  await requireRegularFile(path.join(root, "python", ...(win ? ["python.exe"] : ["bin", "python3"])), win ? undefined : 0o755);
  await requireRegularFile(path.join(root, "VERSION"), win ? undefined : 0o644);
}

export default async function afterPack(context) {
  const resources = context.packager?.getResourcesDir?.(context.appOutDir) ?? (
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, "Atomic.app", "Contents", "Resources")
      : path.join(context.appOutDir, "resources")
  );
  await validateCloudflared(resources, context.electronPlatformName, Boolean(context.packager));
  if (context.packager) {
    await verifyAtomicCli(resources, context.electronPlatformName, true);
    await verifyAtomicEngine(resources, context.electronPlatformName);
  }
  // The bundled npm installs Claude Code, Codex and OpenCode on computers with
  // no Node.js. It ships as one pinned archive (an unpacked copy lost its
  // node_modules in 0.1.121 and 0.1.122), so a real package must carry exactly
  // that archive, with the pinned SHA-512, and a complete npm inside it.
  if (context.packager && context.electronPlatformName !== "linux") {
    await verifyPackagedNpm(path.join(resources, "npm"));
  }
  const browserRoot = path.join(resources, "browser-engine");
  const hasBrowser = await lstat(browserRoot).then(() => true, (error) => {
    if (error?.code === "ENOENT") return false;
    throw error;
  });
  // electron-builder warns and skips missing extraResources. A real package
  // must fail here, before signing, rather than silently ship without Chrome.
  // Windows x64 ships without one for now (BROWSERLESS_TARGETS).
  const arch = { 1: "x64", 3: "arm64" }[context.arch];
  const browserless = BROWSERLESS_TARGETS.includes(`${context.electronPlatformName}-${arch}`);
  if (browserless && hasBrowser) throw new Error(`Packaged ${context.electronPlatformName}-${arch} app has an unreviewed browser-engine folder`);
  if (!browserless && (hasBrowser || context.packager)) {
    if (!arch) throw new Error(`Unsupported desktop browser package architecture: ${context.arch}`);
    await verifyBrowserBundle(browserRoot, `${context.electronPlatformName}-${arch}`);
  }

  // Nothing unsigned ships on Windows (scripts/sign-windows-resources.mjs)
  if (context.electronPlatformName === "win32" && typeof context.packager?.signIf === "function") {
    await signUnsignedWindowsResources(resources, (file) => context.packager.signIf(file));
  }

  if (context.electronPlatformName !== "linux") return;

  // ARM64 currently exposes browser tools, not local desktop control. Never
  // let a stale x64 stage masquerade as a working native ARM64 runtime.
  if (arch === "arm64") {
    for (const name of ["cua-linux-x64", "cua-linux-arm64", "android-platform-tools"]) {
      try { await lstat(path.join(resources, name)); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      throw new Error(`Unsupported ARM64 resource: ${name}`);
    }
    for (const directory of [context.appOutDir, resources]) await requireRealDirectory(directory);
    return;
  }

  const cuaRoot = path.join(resources, "cua-linux-x64");
  const licenses = path.join(cuaRoot, "licenses");
  for (const directory of [context.appOutDir, resources, cuaRoot, licenses]) {
    await requireRealDirectory(directory);
  }
  for (const executable of ["cua-driver", "cua-cursor-theme"]) {
    await requireRegularFile(path.join(cuaRoot, executable), 0o755);
  }
  await requireRegularFile(path.join(cuaRoot, "release.json"), 0o644);
  for (const license of LICENSE_FILES) {
    await requireRegularFile(path.join(licenses, license), 0o644);
  }
}
