// Build the Apple data helper (Calendar, Reminders, Contacts, iCloud Drive,
// read only) as a small background app bundle for each Mac arch, staged under
// dist-native/<arch> for electron-builder (electron-builder.yml,
// mac.extraResources). macOS 14 is the floor: EventKit's full-access requests
// start there, so an older Mac ships the helper but cannot start it and the
// server reports Apple accounts as unavailable.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const electronDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.dirname(electronDir);
const resourcesDir = path.join(electronDir, "resources");

export const appleDataHelperBundle = (arch) => path.join(projectDir, "dist-native", arch, "Atomic Apple Data.app");

export function buildAppleDataHelper(archs = ["arm64", "x64"]) {
  for (const arch of archs) {
    const bundle = appleDataHelperBundle(arch);
    const contents = path.join(bundle, "Contents");
    const binary = path.join(contents, "MacOS", "apple-data-helper");
    rmSync(bundle, { recursive: true, force: true });
    mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    copyFileSync(path.join(resourcesDir, "apple-data-helper-Info.plist"), path.join(contents, "Info.plist"));
    execFileSync(
      "xcrun",
      ["swiftc", "-O", "-target", `${arch === "x64" ? "x86_64" : "arm64"}-apple-macos14`, path.join(resourcesDir, "apple-data-helper.swift"), "-o", binary],
      { stdio: "inherit", timeout: 300_000 },
    );
    // Ad-hoc for development; electron-builder re-signs it with the app's
    // Developer ID and entitlements (build/entitlements.mac.plist).
    execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", bundle], { stdio: "inherit", timeout: 30_000 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildAppleDataHelper();
}
