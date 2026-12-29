// Builds atomic-dictation-win.exe, Atomic Dictation's Parakeet engine for
// Windows (native/AtomicDictationWin, docs/chibitek/dictation.md "Windows"),
// and stages it at dist-native/win32-x64/atomic-dictation-win.exe, which
// electron-builder copies next to atomic-dictation.ps1 (win.extraResources).
// electron-builder signs it with Trusted Signing along with Atomic.exe, and
// the existing Windows resource-signing hook rejects unsigned helpers.
//
// Windows only (sherpa-onnx's static Windows libraries are fetched by its
// build script, pinned to 1.13.8 by Cargo.lock). Elsewhere it skips with a
// warning; ATOMIC_REQUIRE_DICTATION_WIN=1 makes a skip (or a missing Rust
// toolchain) fatal, which the Windows release build sets.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { windowsMsvcEnvironment } from "./build-windows-msvc-env.mjs";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const enginePackage = path.join(projectDir, "native", "AtomicDictationWin");
export const engineStaged = path.join(projectDir, "dist-native", "win32-x64", "atomic-dictation-win.exe");
const required = process.platform === "win32" || process.env.ATOMIC_REQUIRE_DICTATION_WIN === "1";

function refuse(message) {
  if (required) throw new Error(message);
  console.warn(`warning: ${message} The Windows app falls back to Windows speech recognition.`);
  return null;
}

export function verifyEngineProbe(probe) {
  if (probe.error || probe.status !== 2) throw new Error("Windows dictation engine failed its startup probe.");
  const result = JSON.parse(probe.stdout.trim());
  if (result.type !== "error" || result.code !== "model-missing") throw new Error("Windows dictation engine returned an unexpected startup response.");
}

export function buildDictationEngine() {
  if (process.platform !== "win32") return refuse("Atomic Dictation engine skipped: it builds on Windows only.");
  try { execFileSync("cargo", ["--version"], { stdio: "ignore" }); } catch { return refuse("Atomic Dictation engine skipped: cargo is not installed."); }
  const env = windowsMsvcEnvironment();
  execFileSync("cargo", ["test", "--locked", "--no-default-features", "--manifest-path", path.join(enginePackage, "Cargo.toml")], { env, stdio: "inherit", timeout: 10 * 60_000 });
  execFileSync("cargo", ["build", "--release", "--locked", "--manifest-path", path.join(enginePackage, "Cargo.toml"), "--target", "x86_64-pc-windows-msvc"], {
    env, stdio: "inherit",
    timeout: 30 * 60_000,
  });
  const built = path.join(enginePackage, "target", "x86_64-pc-windows-msvc", "release", "atomic-dictation-win.exe");
  const probe = spawnSync(built, [], { encoding: "utf8", timeout: 15_000, windowsHide: true });
  verifyEngineProbe(probe);
  mkdirSync(path.dirname(engineStaged), { recursive: true });
  copyFileSync(built, engineStaged);
  // Development runs (windowsEnginePath, unpackaged) look in target/release.
  const dev = path.join(enginePackage, "target", "release");
  mkdirSync(dev, { recursive: true });
  copyFileSync(built, path.join(dev, "atomic-dictation-win.exe"));
  console.log(`Atomic Dictation engine: ${engineStaged}`);
  return engineStaged;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDictationEngine();
