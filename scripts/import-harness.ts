// Harness importer entry point. Writes a review folder only; it never
// touches an Atomic data directory. See server/harness-import/.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The shared bot-package code resolves an Atomic data dir at import time.
// Point it at a throwaway folder so this script cannot touch the real one.
process.env.OMB_DATA_DIR = mkdtempSync(join(tmpdir(), "atomic-harness-import-"));

const { parseArgs, runImport } = await import("../server/harness-import/cli.ts");

try {
  runImport(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
