// The runtimes Atomic brings for engines and MCP servers on a computer that
// has none: node and npx (its own, server/node-runtime.ts) and uv
// (downloaded on first use, server/uv-runtime.ts).
import { findCliCandidates } from "./env-path.ts";
import { ensureNodeShim, ensureNpxShim } from "./node-runtime.ts";
import { ensureUvx, registerManagedUv } from "./uv-runtime.ts";

/** At boot. Engines installed with the bundled npm start through
 * `#!/usr/bin/env node`; on the packaged app that node is Electron's own
 * runtime. The bundled npm (Resources/npm/npm-<version>.tgz) is extracted
 * soon after, so the first "Connect Claude" does not wait. Never throws. */
export function startManagedRuntimes(): void {
  ensureNodeShim();
  registerManagedUv();
  setTimeout(() => void ensureNpxShim(), 2_000).unref?.();
}

/** What a server from the Marketplace needs before its first start. */
export async function prepareMcpRuntime(kind: string): Promise<void> {
  if (kind === "npm" || kind === "remote") ensureNpxShim();
  if (kind === "pypi") await ensureUvx();
  if (kind === "docker" && !findCliCandidates("docker").length) {
    throw new Error("This server only comes as a Docker image. Install Docker Desktop, open it once, then add the server again.");
  }
}
