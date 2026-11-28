// Keep install-time setup in one cross-platform Node entry point. The hook
// installer intentionally exits early in CI/already-configured checkouts, so
// run each step as its own child rather than importing it into this process.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
for (const script of ["install-git-hooks.mjs", "build-chibitek-mcp-remote.mjs"]) {
  execFileSync(process.execPath, [join(scripts, script)], { stdio: "inherit" });
}
