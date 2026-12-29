// Build the Atomic Engine package, one self-contained archive per OS and
// architecture, from a clean checkout of the private engine repository
// (chibitek/atomic-engine):
//
//   node scripts/build-atomic-engine.mjs --engine ~/repos/atomic-engine [--out release-engine] [--platform darwin-arm64,win32-x64]
//
// Each archive holds:
//   atomic-engine/python/   a pinned python-build-standalone CPython (SHA-256
//                           checked), with the engine's locked dependencies
//                           (uv.lock, hashes required, wheels only) installed
//                           into its site-packages for THAT platform;
//   atomic-engine/src/      the engine's source at the commit, without tests,
//                           docs or the desktop/web apps, found through a
//                           relative .pth file (the engine reads its assets
//                           from the source layout and does not ship wheels);
//   atomic-engine/bin/      the tirith command scanner (macOS; pinned, SHA-256 checked);
//   atomic-engine/VERSION   <pyproject version>-<commit>.
//
// Nothing is compiled: every dependency is a published wheel for the target,
// so all three platforms build on one Mac and none needs WSL. Atomic starts
// the result as `<python> -m hermes_cli.main acp` (server/atomic-engine-runtime.ts),
// and its CI installs and starts it on each OS. Writes <out>/atomic-engine-<version>.json
// with every archive's size and SHA-512. `pnpm release:engine` uploads them.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** python-build-standalone release and per-target SHA-256 (from its SHA256SUMS). */
export const PBS = {
  release: "20261001",
  python: "3.12.15",
  targets: {
    "darwin-arm64": { triple: "aarch64-apple-darwin", sha256: "10cab8f6ed6202fdd81637aa6eda4af8d5b7eaa8fc42f9df3c6bea4923de0d93" },
    "darwin-x64": { triple: "x86_64-apple-darwin", sha256: "d101ac54bc34afff54741406261325dc896b7b646a36a58fff4845ef0a00b2ce" },
    "win32-x64": { triple: "x86_64-pc-windows-msvc", sha256: "52124cee54126f3f360eaa378288f6f64c402c983a3c14c95eff67f4af986aaa" },
    "linux-x64": { triple: "x86_64-unknown-linux-gnu", sha256: "7bb1659e3235077b7f63d5b6eb6ce653c6fcd6c5041e9d5f73b42ce10421464d" },
    "linux-arm64": { triple: "aarch64-unknown-linux-gnu", sha256: "0b35f4dc08d58534eb82e024989e2db9873885dccd4f2a316ff55c0cec146123" },
  },
};

/** The command scanner the engine runs before every shell command (tirith),
 * pinned and SHA-256 checked like the Python above, and shipped inside the
 * package at atomic-engine/bin/tirith so the engine never downloads it at
 * runtime (an unpinned "latest" download that also failed on Macs whose
 * Python has no CA bundle). tirith has no Windows integration in the engine,
 * so Windows keeps the built-in pattern matcher and gets no binary. */
export const TIRITH = {
  version: "0.4.2",
  targets: {
    "darwin-arm64": { triple: "aarch64-apple-darwin", sha256: "551f9a6ebf58344e7d0aa06bcc78d7a4f2f7b44b8011be563e0a91976cc9c4df" },
    "darwin-x64": { triple: "x86_64-apple-darwin", sha256: "dda8a14df00a49c4b0f607c15a82259f96c94da91b09718a7ebbc34a831d6f54" },
  },
};

/** What a release builds from one Mac. Intel Macs (darwin-x64) are built on
 * an Intel runner by chibitek/atomic-engine's "Atomic package (Intel Mac)"
 * workflow instead: the engine pins cryptography 50.0.0, which has no x86_64
 * macOS wheel, so it is compiled there from the locked sdist against a static
 * OpenSSL. `pnpm release:engine --dir <that artifact>` adds it to the version. */
export const DEFAULT_PLATFORMS = ["darwin-arm64", "win32-x64", "linux-x64", "linux-arm64"];

/** Top-level paths of the engine checkout that the packaged engine never reads. */
export const SOURCE_EXCLUDES = [
  "tests", "tests-js", "apps", "contributors", "website", "evals", "docker", "nix", "ui-tui", "web",
  "flake.nix", "flake.lock", "docker-compose.yml", "docker-compose.windows.yml", "Dockerfile",
  "README.es.md", "README.ur-pk.md", "README.zh-CN.md", "CONTRIBUTING.es.md", "SECURITY.es.md",
];

/** Where each target's interpreter keeps site-packages, relative to python/. */
export function sitePackages(platform, python = PBS.python) {
  const minor = python.split(".").slice(0, 2).join(".");
  return platform.startsWith("win32") ? join("Lib", "site-packages") : join("lib", `python${minor}`, "site-packages");
}

/** The .pth line: from site-packages up to atomic-engine/, then src. */
export function pthLine(platform) {
  return platform.startsWith("win32") ? "../../../src" : "../../../../src";
}

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed (${result.status ?? result.error?.message})`);
};

function parseArgs(argv) {
  const value = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const engine = value("--engine");
  if (!engine) throw new Error("usage: build-atomic-engine.mjs --engine <atomic-engine checkout> [--out <dir>] [--platform darwin-arm64,win32-x64,linux-x64,linux-arm64]");
  const platforms = (value("--platform") ?? DEFAULT_PLATFORMS.join(",")).split(",").filter(Boolean);
  for (const platform of platforms) if (!PBS.targets[platform]) throw new Error(`unknown platform ${platform}`);
  return { engine: resolve(engine), out: resolve(value("--out") ?? "release-engine"), platforms };
}

async function download(url, file, sha256) {
  if (!existsSync(file)) {
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (actual !== sha256) {
    rmSync(file, { force: true });
    throw new Error(`${url}: SHA-256 ${actual} is not the pinned ${sha256}`);
  }
}

export async function buildAtomicEngine({ engine, out, platforms }) {
  const git = (...args) => execFileSync("git", ["-C", engine, ...args], { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "--untracked-files=no")) throw new Error(`${engine} has uncommitted changes: build from a clean checkout`);
  const commit = git("rev-parse", "HEAD");
  const pyVersion = /^version = "([^"]+)"/m.exec(readFileSync(join(engine, "pyproject.toml"), "utf8"))?.[1];
  if (!pyVersion) throw new Error("no version in pyproject.toml");
  const version = `${pyVersion}-${commit.slice(0, 7)}`;
  mkdirSync(out, { recursive: true });
  const work = join(out, ".work");
  mkdirSync(work, { recursive: true });

  // The locked dependency set, hashes included, for every platform at once
  // (environment markers pick each platform's share).
  const requirements = join(work, "requirements.txt");
  run("uv", ["export", "--frozen", "--no-dev", "--extra", "all", "--no-emit-project", "--format", "requirements-txt", "-o", requirements], { cwd: engine });

  // The engine's source at this commit, minus what it never reads.
  const source = join(work, "src");
  rmSync(source, { recursive: true, force: true });
  mkdirSync(source, { recursive: true });
  const archive = join(work, "src.tar");
  run("git", ["-C", engine, "archive", "--format=tar", "-o", archive, commit]);
  run("tar", ["-xf", archive, "-C", source]);
  for (const name of SOURCE_EXCLUDES) rmSync(join(source, name), { recursive: true, force: true });

  const files = [];
  for (const platform of platforms) {
    const target = PBS.targets[platform];
    console.log(`\n==> ${platform}`);
    const pbsName = `cpython-${PBS.python}+${PBS.release}-${target.triple}-install_only_stripped.tar.gz`;
    const pbsFile = join(work, pbsName);
    await download(`https://github.com/astral-sh/python-build-standalone/releases/download/${PBS.release}/${encodeURIComponent(pbsName)}`, pbsFile, target.sha256);

    const stage = join(work, `stage-${platform}`);
    rmSync(stage, { recursive: true, force: true });
    const root = join(stage, "atomic-engine");
    mkdirSync(root, { recursive: true });
    run("tar", ["-xzf", pbsFile, "-C", root]);
    const site = join(root, "python", sitePackages(platform));
    if (!existsSync(site)) throw new Error(`${platform}: no ${site} in ${pbsName}`);
    run("uv", [
      "pip", "install", "--target", site, "--python-platform", target.triple, "--python-version", PBS.python.split(".").slice(0, 2).join("."),
      "--require-hashes", "--no-deps", "--only-binary", ":all:", "--no-cache", "-r", requirements,
    ]);
    // --target writes console scripts for THIS machine; nothing runs them.
    rmSync(join(site, "bin"), { recursive: true, force: true });
    cpSync(source, join(root, "src"), { recursive: true });
    const tirith = TIRITH.targets[platform];
    if (tirith) {
      const tirithName = `tirith-${tirith.triple}.tar.gz`;
      const tirithFile = join(work, `tirith-${TIRITH.version}-${tirithName}`);
      await download(`https://github.com/sheeki03/tirith/releases/download/v${TIRITH.version}/${tirithName}`, tirithFile, tirith.sha256);
      const bin = join(root, "bin");
      mkdirSync(bin, { recursive: true });
      run("tar", ["-xzf", tirithFile, "-C", bin, "tirith"]);
      chmodSync(join(bin, "tirith"), 0o755);
    }
    writeFileSync(join(site, "atomic-engine.pth"), `${pthLine(platform)}\n`);
    writeFileSync(join(root, "VERSION"), `${version}\n`);
    writeFileSync(join(root, "COMMIT"), `${commit}\n`);

    const file = `atomic-engine-${version}-${platform}.tar.gz`;
    const path = join(out, file);
    rmSync(path, { force: true });
    run("tar", ["-czf", path, "-C", stage, "atomic-engine"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const bytes = statSync(path).size;
    const sha512 = createHash("sha512").update(readFileSync(path)).digest("hex");
    files.push({ platform, file, bytes, sha512 });
    console.log(`${file}: ${bytes} bytes, sha512 ${sha512.slice(0, 16)}…`);
  }

  const manifest = { version, commit, python: PBS.python, files };
  const manifestFile = join(out, `atomic-engine-${version}.json`);
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`\nwrote ${manifestFile}`);
  return { manifest, manifestFile };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    await buildAtomicEngine(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`build-atomic-engine: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

export { parseArgs as buildAtomicEngineArgs };
