// Build Apple's on-device model helper as a small background app bundle,
// arm64 only: Apple Intelligence needs Apple silicon, so the Intel app ships
// without it and the engine reports unavailable there. The bundle is staged
// under dist-native/arm64, which electron-builder copies into the arm64 app
// only (electron-builder.yml, mac.extraResources).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const electronDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.dirname(electronDir);
const resourcesDir = path.join(electronDir, "resources");

export const intelligenceHelperBundle = path.join(projectDir, "dist-native", "arm64", "Atomic Intelligence.app");
export const intelligenceHelperBinary = path.join(intelligenceHelperBundle, "Contents", "MacOS", "intelligence-helper");

/** True when the active SDK can compile against FoundationModels (Xcode 26+). */
export function sdkHasFoundationModels() {
  try {
    const sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], { timeout: 30_000 }).toString().trim();
    return existsSync(path.join(sdk, "System", "Library", "Frameworks", "FoundationModels.framework"));
  } catch {
    return false;
  }
}

/** Builds the bundle. Returns false (and builds nothing) when the SDK has no
 * FoundationModels, unless ATOMIC_REQUIRE_INTELLIGENCE=1 makes that fatal. */
export function buildIntelligenceHelper() {
  if (!sdkHasFoundationModels()) {
    const message = "Atomic Intelligence helper skipped: this Xcode SDK has no FoundationModels (Xcode 26 or later is needed).";
    if (process.env.ATOMIC_REQUIRE_INTELLIGENCE === "1") throw new Error(message);
    console.warn(message);
    rmSync(intelligenceHelperBundle, { recursive: true, force: true });
    return false;
  }
  const contents = path.join(intelligenceHelperBundle, "Contents");
  rmSync(intelligenceHelperBundle, { recursive: true, force: true });
  mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  copyFileSync(path.join(resourcesDir, "intelligence-helper-Info.plist"), path.join(contents, "Info.plist"));
  // macos12 matches the app's LSMinimumSystemVersion. FoundationModels is
  // weak-linked so the helper still starts on older macOS and answers
  // availability with os-too-old instead of failing to load.
  execFileSync(
    "xcrun",
    [
      "swiftc", "-O", "-parse-as-library",
      "-target", "arm64-apple-macos12",
      "-Xlinker", "-weak_framework", "-Xlinker", "FoundationModels",
      path.join(resourcesDir, "intelligence-helper.swift"),
      "-o", intelligenceHelperBinary,
    ],
    { stdio: "inherit", timeout: 300_000 },
  );
  const archs = execFileSync("lipo", ["-archs", intelligenceHelperBinary], { timeout: 60_000 }).toString().trim();
  if (archs !== "arm64") throw new Error(`intelligence helper is not arm64-only: ${archs}`);
  // A stable ad-hoc identity for development; electron-builder replaces it
  // with the Developer ID signature when it signs the containing app.
  execFileSync(
    "codesign",
    ["--force", "--sign", "-", "--options", "runtime", intelligenceHelperBundle],
    { stdio: "inherit", timeout: 30_000 },
  );
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildIntelligenceHelper();
}
