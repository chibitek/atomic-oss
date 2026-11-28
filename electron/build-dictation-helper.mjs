// Build Atomic Dictation.app, the system-wide dictation helper
// (native/AtomicDictation, docs/chibitek/dictation.md). arm64 only, like
// Atomic Intelligence.app: Parakeet runs on the Neural Engine and the helper
// is staged under dist-native/arm64, which electron-builder copies into the
// arm64 app only (electron-builder.yml, mac.extraResources). The Intel app
// ships without system-wide dictation.
//
// It needs Xcode 26 or later (the macOS 26 SDK has SpeechAnalyzer). An older
// SDK skips the helper with a warning, unless ATOMIC_REQUIRE_DICTATION=1
// (`pnpm release:mac` sets it) makes that fatal.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const electronDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.dirname(electronDir);
export const dictationPackage = path.join(projectDir, "native", "AtomicDictation");

export const dictationHelperBundle = path.join(projectDir, "dist-native", "arm64", "Atomic Dictation.app");
export const dictationHelperBinary = path.join(dictationHelperBundle, "Contents", "MacOS", "atomic-dictation");
export const DICTATION_BUNDLE_ID = "com.chibitek.atomic.dictation";

/** True when the active SDK has SpeechAnalyzer (Xcode 26+). */
export function sdkHasSpeechAnalyzer() {
  try {
    const sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], { timeout: 30_000 }).toString().trim();
    const iface = path.join(sdk, "System", "Library", "Frameworks", "Speech.framework", "Modules", "Speech.swiftmodule", "arm64e-apple-macos.swiftinterface");
    return existsSync(iface) && readFileSync(iface, "utf8").includes("actor SpeechAnalyzer");
  } catch {
    return false;
  }
}

/** The Info.plist with the app's version stamped in. */
export function stampedInfoPlist(template, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`bad version for the dictation helper: ${version}`);
  return template.replace(
    /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
    `$1${version}$2`,
  ).replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`);
}

/** Builds the bundle. Returns false (and builds nothing) on a machine that
 * cannot, unless ATOMIC_REQUIRE_DICTATION=1 makes that fatal. */
export function buildDictationHelper({ env = process.env } = {}) {
  const refuse = (message) => {
    if (env.ATOMIC_REQUIRE_DICTATION === "1") throw new Error(message);
    console.warn(message);
    rmSync(dictationHelperBundle, { recursive: true, force: true });
    return false;
  };
  if (process.platform !== "darwin") return refuse("Atomic Dictation helper skipped: it builds on macOS only.");
  if (!sdkHasSpeechAnalyzer()) return refuse("Atomic Dictation helper skipped: this Xcode SDK has no SpeechAnalyzer (Xcode 26 or later is needed).");

  const buildEnv = { ...env, MACOSX_DEPLOYMENT_TARGET: "14.0" };
  const swift = ["swift", "build", "-c", "release", "--arch", "arm64", "--package-path", dictationPackage];
  execFileSync("xcrun", swift, { stdio: "inherit", timeout: 1_800_000, env: buildEnv });
  const binDir = execFileSync("xcrun", [...swift, "--show-bin-path"], { timeout: 300_000, env: buildEnv }).toString().trim();
  const built = path.join(binDir, "atomic-dictation");
  if (!existsSync(built)) throw new Error(`swift build produced no helper at ${built}`);

  const contents = path.join(dictationHelperBundle, "Contents");
  rmSync(dictationHelperBundle, { recursive: true, force: true });
  mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  mkdirSync(path.join(contents, "Resources"), { recursive: true });
  const version = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")).version;
  writeFileSync(path.join(contents, "Info.plist"), stampedInfoPlist(readFileSync(path.join(dictationPackage, "Info.plist"), "utf8"), version));
  copyFileSync(path.join(projectDir, "build", "icon.icns"), path.join(contents, "Resources", "AppIcon.icns"));
  copyFileSync(built, dictationHelperBinary);

  // swift build leaves an rpath into this machine's Xcode toolchain; a
  // shipped binary must never point at the build machine (Mabel's B5 bug).
  const loadCommands = execFileSync("otool", ["-l", dictationHelperBinary], { timeout: 60_000 }).toString();
  for (const match of loadCommands.matchAll(/path (\/Applications\/Xcode[^ ]*|\/Library\/Developer[^ ]*) \(offset/g)) {
    execFileSync("install_name_tool", ["-delete_rpath", match[1], dictationHelperBinary], { timeout: 60_000 });
  }
  const linked = execFileSync("otool", ["-L", dictationHelperBinary], { timeout: 60_000 }).toString();
  const foreign = linked.split("\n").slice(1).map((line) => line.trim().split(" ")[0]).filter((lib) => lib && !lib.startsWith("/System/") && !lib.startsWith("/usr/lib/"));
  if (foreign.length) throw new Error(`dictation helper links libraries outside macOS: ${foreign.join(", ")}`);
  const archs = execFileSync("lipo", ["-archs", dictationHelperBinary], { timeout: 60_000 }).toString().trim();
  if (archs !== "arm64") throw new Error(`dictation helper is not arm64-only: ${archs}`);

  // A stable ad-hoc identity for development; electron-builder replaces it
  // with the Developer ID signature when it signs the containing app.
  execFileSync(
    "codesign",
    ["--force", "--sign", "-", "--options", "runtime", "--identifier", DICTATION_BUNDLE_ID,
      "--entitlements", path.join(dictationPackage, "AtomicDictation.entitlements"), dictationHelperBundle],
    { stdio: "inherit", timeout: 60_000 },
  );
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildDictationHelper();
}
