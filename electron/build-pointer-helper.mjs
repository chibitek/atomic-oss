// Build the Show and tell helper (native/pointer, docs/chibitek/show-and-tell.md) as a small background app bundle for
// each Mac arch, staged under dist-native/<arch> for electron-builder (electron-builder.yml, mac.extraResources).
// It runs as a child of Atomic, so macOS counts its Accessibility and Screen Recording as Atomic's own.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stampedInfoPlist } from "./build-dictation-helper.mjs";

const projectDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pointerPackage = path.join(projectDir, "native", "pointer");

export const pointerHelperBundle = arch => path.join(projectDir, "dist-native", arch, "Atomic Pointer.app");

export function buildPointerHelper(archs = ["arm64", "x64"]) {
  const version = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")).version;
  for (const arch of archs) {
    const swift = ["swift", "build", "-c", "release", "--arch", arch === "x64" ? "x86_64" : "arm64", "--package-path", pointerPackage, "--product", "pointer-helper"];
    execFileSync("xcrun", swift, { stdio: "inherit", timeout: 600_000 });
    const built = path.join(execFileSync("xcrun", [...swift, "--show-bin-path"], { timeout: 60_000 }).toString().trim(), "pointer-helper");
    const bundle = pointerHelperBundle(arch);
    const contents = path.join(bundle, "Contents");
    const binary = path.join(contents, "MacOS", "pointer-helper");
    rmSync(bundle, { recursive: true, force: true });
    mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    writeFileSync(path.join(contents, "Info.plist"), stampedInfoPlist(readFileSync(path.join(pointerPackage, "Info.plist"), "utf8"), version));
    copyFileSync(built, binary);
    // A shipped binary must never point into the build machine's Xcode.
    const loads = execFileSync("otool", ["-l", binary], { timeout: 60_000 }).toString();
    for (const [, rpath] of loads.matchAll(/path (\/Applications\/Xcode[^ ]*|\/Library\/Developer[^ ]*) \(offset/g)) {
      execFileSync("install_name_tool", ["-delete_rpath", rpath, binary], { timeout: 60_000 });
    }
    // Ad-hoc for development; electron-builder re-signs it with the app's Developer ID.
    execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", bundle], { stdio: "inherit", timeout: 60_000 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) buildPointerHelper();
