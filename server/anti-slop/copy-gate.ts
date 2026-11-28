// The copy gate: run the anti-slop checker over the house docs and fail when
// any of them has a violation. `pnpm lint` runs `pnpm copy:check --strict`,
// so the CI "typecheck + lint" job and the pre-push hook fail on it, and
// copy-gate.test.ts checks the same pages in the vitest suite.
//
// Scope is an allowlist, not every Markdown file: a page joins the list once
// it passes, so older docs, test fixtures and the banned lists themselves
// (which are TypeScript, not copy) never break the build.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

import { checkCopy, type CheckOptions, type CopyReport } from "./checker.ts";

/** Pages and folders the gate checks by default, relative to the repo root. */
export const COPY_GATE_PATHS: readonly string[] = [
  "AGENTS.md",
  "docs/chibitek/anti-slop.md",
  "docs/chibitek/spec-to-ship.md",
  "docs/chibitek/spec-to-ship",
  "docs/chibitek/watch-along",
  "apps/docs/content/docs/features/watch-along.mdx",
];

export const COPY_EXTENSIONS: readonly string[] = [".md", ".mdx", ".markdown", ".txt", ".html"];

/** Folder names a walk never enters. */
const SKIPPED_FOLDERS = new Set(["node_modules", ".git", "fixtures", "fixture", "__snapshots__", "dist", "dist-server"]);

/** Every copy file under `paths`, sorted, relative to `root`. A path that
 * names a file is taken as is, whatever its extension. */
export function collectCopyFiles(root: string, paths: readonly string[]): string[] {
  const found = new Set<string>();
  const walk = (absolute: string) => {
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const child = join(absolute, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) walk(child);
      } else if (COPY_EXTENSIONS.includes(extname(entry.name).toLowerCase())) {
        found.add(relative(root, child).split(sep).join("/"));
      }
    }
  };
  for (const path of paths) {
    const absolute = resolve(root, path);
    if (!existsSync(absolute)) throw new Error(`copy gate: no such file or folder: ${path}`);
    if (statSync(absolute).isDirectory()) walk(absolute);
    else found.add(relative(root, absolute).split(sep).join("/"));
  }
  return [...found].sort();
}

export interface GateFile {
  path: string;
  report: CopyReport;
}

export interface GateResult {
  files: GateFile[];
  errors: number;
  warnings: number;
  /** Errors, or warnings under `strict`. */
  failed: boolean;
}

export interface GateOptions extends CheckOptions {
  root: string;
  paths?: readonly string[];
  /** Warnings fail the gate too. */
  strict?: boolean;
}

export function runCopyGate(options: GateOptions): GateResult {
  const files = collectCopyFiles(options.root, options.paths ?? COPY_GATE_PATHS).map((path) => ({
    path,
    report: checkCopy(readFileSync(resolve(options.root, path), "utf8"), options),
  }));
  const errors = files.reduce((sum, file) => sum + file.report.errors, 0);
  const warnings = files.reduce((sum, file) => sum + file.report.warnings, 0);
  return { files, errors, warnings, failed: errors > 0 || Boolean(options.strict && warnings > 0) };
}
