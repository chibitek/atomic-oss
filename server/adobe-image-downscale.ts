// Shrinking a preview image before it reaches a model, with what the
// operating system already has. macOS ships `sips`; elsewhere there is no
// tool Atomic can count on, so the caller replaces an oversized image with a
// one-line note instead (server/adobe-edit-gate.ts trimResultImages).
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Downscaler } from "./adobe-edit-gate.ts";

const SIPS = "/usr/bin/sips";
const TIMEOUT_MS = 15_000;

function run(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: TIMEOUT_MS }, (error) => (error ? reject(error) : resolve()));
  });
}

/** The downscaler for this computer, or undefined when it has none. */
export function platformDownscaler(platform: NodeJS.Platform = process.platform): Downscaler | undefined {
  if (platform !== "darwin") return undefined;
  return async (bytes, _mime, maxEdge) => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-preview-"));
    try {
      const input = join(dir, "in");
      const output = join(dir, "out.png");
      writeFileSync(input, bytes, { mode: 0o600 });
      await run(SIPS, ["-Z", String(maxEdge), "-s", "format", "png", input, "--out", output]);
      return readFileSync(output);
    } catch {
      return null;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
