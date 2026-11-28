// Build the vetted RTK source (third_party/rtk/source, shared/addons.ts "rtk")
// into dist-native/rtk/darwin-<arch>/rtk for the Mac app.
//
//   node scripts/build-rtk.mjs            both Mac arches this toolchain can build
//   node scripts/build-rtk.mjs --arch arm64
//
// The build is `cargo build --release --locked` with no telemetry endpoint:
// RTK compiles its telemetry URL and token in from RTK_TELEMETRY_URL and
// RTK_TELEMETRY_TOKEN at build time, so both are removed from the environment
// and the finished binary is checked for any URL that is not in RTK's own
// help text. An arch whose Rust target is not installed (Homebrew's Rust
// ships only the host's) is skipped with a warning and that app ships without
// RTK; ATOMIC_REQUIRE_RTK=1 makes a skip fatal.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RTK_SOURCE = path.join(projectDir, "third_party", "rtk", "source");
const VENDORED = JSON.parse(readFileSync(path.join(projectDir, "third_party", "rtk", "VENDORED.json"), "utf8"));
const TARGETS = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" };
const hostArch = process.arch === "arm64" ? "arm64" : "x64";

export const stagedRtk = (arch) => path.join(projectDir, "dist-native", "rtk", `darwin-${arch}`, "rtk");

/** Hosts RTK itself documents and links to in its help text; anything else
 * in the binary would be a destination nobody reviewed. */
const KNOWN_URL_HOSTS = new Set(VENDORED.knownUrlHosts);

export function embeddedUrls(binary) {
  const text = readFileSync(binary).toString("latin1");
  return [...new Set(text.match(/https?:\/\/[A-Za-z0-9.-]+[A-Za-z0-9._~:/?#@!$&*+,;=%-]*/g) ?? [])].sort();
}

export function unknownUrls(urls) {
  return urls.filter((url) => {
    const host = new URL(url).hostname;
    return !KNOWN_URL_HOSTS.has(host) && ![...KNOWN_URL_HOSTS].some((known) => host.endsWith(`.${known}`));
  });
}

function rustc(args) {
  return execFileSync("rustc", args, { encoding: "utf8", timeout: 60_000 }).trim();
}

function targetInstalled(triple) {
  if (TARGETS[hostArch] === triple) return true;
  try {
    const libdir = rustc(["--print", "target-libdir", "--target", triple]);
    return existsSync(libdir) && execFileSync("ls", [libdir], { encoding: "utf8" }).includes("libstd");
  } catch {
    return false;
  }
}

function checkSource() {
  const manifest = readFileSync(path.join(RTK_SOURCE, "Cargo.toml"), "utf8");
  const version = /^version\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
  if (version !== VENDORED.version) throw new Error(`third_party/rtk/source is RTK ${version}, VENDORED.json pins ${VENDORED.version}`);
  const toolchain = rustc(["--version"]);
  if (!toolchain.startsWith(`rustc ${VENDORED.rustc} `)) {
    throw new Error(`RTK is built with rustc ${VENDORED.rustc} (third_party/rtk/VENDORED.json); this machine has ${toolchain}. Update the pin after reviewing the new toolchain, or install that version.`);
  }
}

export function buildRtk(arch) {
  const triple = TARGETS[arch];
  if (!triple) throw new Error(`unknown arch ${arch}`);
  if (!targetInstalled(triple)) {
    const message = `RTK ${arch} skipped: the ${triple} Rust target is not installed (rustup target add ${triple}). The ${arch} app ships without RTK.`;
    if (process.env.ATOMIC_REQUIRE_RTK === "1") throw new Error(message);
    console.warn(message);
    rmSync(path.dirname(stagedRtk(arch)), { recursive: true, force: true });
    return false;
  }
  const env = { ...process.env, CARGO_TARGET_DIR: path.join(projectDir, "dist-native", "rtk-build") };
  delete env.RTK_TELEMETRY_URL;
  delete env.RTK_TELEMETRY_TOKEN;
  const cross = triple !== TARGETS[hostArch];
  execFileSync(
    "cargo",
    ["build", "--release", "--locked", "--manifest-path", path.join(RTK_SOURCE, "Cargo.toml"), ...(cross ? ["--target", triple] : [])],
    { stdio: "inherit", env, timeout: 30 * 60_000 },
  );
  const built = path.join(env.CARGO_TARGET_DIR, ...(cross ? [triple] : []), "release", "rtk");
  const archs = execFileSync("lipo", ["-archs", built], { encoding: "utf8" }).trim();
  const expected = arch === "arm64" ? "arm64" : "x86_64";
  if (archs !== expected) throw new Error(`RTK ${arch} build is ${archs}, expected ${expected}`);
  const unexpected = unknownUrls(embeddedUrls(built));
  if (unexpected.length) throw new Error(`RTK ${arch} build embeds URLs nobody reviewed: ${unexpected.join(", ")}`);
  const staged = stagedRtk(arch);
  rmSync(path.dirname(staged), { recursive: true, force: true });
  mkdirSync(path.dirname(staged), { recursive: true });
  copyFileSync(built, staged);
  chmodSync(staged, 0o755);
  // A stable ad-hoc identity for development; electron-builder replaces it
  // with the Developer ID signature when it signs the containing app.
  execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", staged], { stdio: "inherit", timeout: 60_000 });
  return true;
}

export function buildAll(arches) {
  checkSource();
  return Object.fromEntries(arches.map((arch) => [arch, buildRtk(arch)]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== "darwin") {
    console.warn("RTK is built for the Mac app only; skipped.");
  } else {
    const index = process.argv.indexOf("--arch");
    const arches = index === -1 ? ["arm64", "x64"] : [process.argv[index + 1]];
    console.log(JSON.stringify(buildAll(arches)));
  }
}
