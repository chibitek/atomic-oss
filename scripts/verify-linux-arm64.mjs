// Atomic Engineering, 2026-10-15: verify the native Spark candidate after packaging.
// Run on an ARM64 Ubuntu CI runner: node scripts/verify-linux-arm64.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { executableTarget, verifyCloudflaredExecutable } from "./prepare-cloudflared.mjs";
import { verifyPackagedFeed } from "./release-feed.mjs";
import { verifyBrowserBundle } from "./prepare-browser.mjs";

assert.equal(process.platform, "linux");
assert.equal(process.arch, "arm64");
const files = readdirSync("release").filter((name) => name.endsWith(".deb"));
assert.equal(files.length, 1);
const deb = resolve("release", files[0]);
for (const [field, expected] of Object.entries({ Architecture: "arm64", Version: "0.1.141", Package: "atomic" })) {
  assert.equal(execFileSync("dpkg-deb", ["--field", deb, field], { encoding: "utf8" }).trim(), expected);
}
const temp = mkdtempSync(join(tmpdir(), "atomic-arm64-deb-"));
try {
  execFileSync("dpkg-deb", ["--extract", deb, temp]);
  const app = join(temp, "opt/Atomic");
  const resources = join(app, "resources");
  assert.equal(executableTarget(readFileSync(join(app, "openmausbot"))), "linux-arm64");
  verifyCloudflaredExecutable(join(resources, "cloudflared/cloudflared"), "linux-arm64");
  await verifyBrowserBundle(join(resources, "browser-engine"), "linux-arm64");
  verifyPackagedFeed(readFileSync(join(resources, "app-update.yml"), "utf8"), readFileSync("electron-builder.yml", "utf8"));
  assert.equal(readFileSync(join(resources, "package-type"), "utf8").trim(), "deb");
  for (const file of ["app.asar", "ui/index.html", "server/index.js"]) assert(existsSync(join(resources, file)), file);
  for (const file of ["cua-linux-x64", "cua-linux-arm64", "android-platform-tools"]) assert(!existsSync(join(resources, file)), file);
  const version = execFileSync(join(app, "openmausbot"), ["--version"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" });
  assert.match(version, /^v\d+/);
  console.log("ARM64 DEB metadata, native runtime, browser, tunnel and Atomic feed verified.");
} finally { rmSync(temp, { recursive: true, force: true }); }
