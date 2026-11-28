// Write a review folder. The folder must sit outside any git working tree
// and outside the source backup, and every byte is scanned once more before
// anything is written: a finding here aborts the whole write.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ConversionResult } from "./convert.ts";
import { buildManifest, MANIFEST_FORMAT, renderReport } from "./report.ts";
import { scanText } from "./secrets.ts";

/** Nearest git working tree (a `.git` dir or file) containing `path`, if any. */
export function enclosingGitTree(path: string): string | null {
  let current = resolve(path);
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

export interface WriteOptions {
  outDir: string;
  sourceRoot: string;
  includeDisabled: boolean;
  generatedAt?: string;
}

export interface WrittenFolder {
  outDir: string;
  files: string[];
}

export function writeReviewFolder(result: ConversionResult, options: WriteOptions): WrittenFolder {
  const outDir = resolve(options.outDir);
  const repo = enclosingGitTree(outDir);
  if (repo) throw new Error(`Refusing to write inside a git working tree (${repo}). Choose an output folder outside any repository.`);
  if (inside(outDir, resolve(options.sourceRoot))) throw new Error("Refusing to write inside the source backup.");

  if (existsSync(outDir)) {
    if (!lstatSync(outDir).isDirectory()) throw new Error("The output path exists and is not a folder.");
    const entries = readdirSync(outDir);
    if (entries.length) {
      let previous: unknown = null;
      try {
        previous = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
      } catch {
        previous = null;
      }
      if ((previous as { format?: unknown } | null)?.format !== MANIFEST_FORMAT) {
        throw new Error("The output folder is not empty and is not a previous import review. Choose an empty folder.");
      }
    }
  }

  const skills = result.skillFiles.map((skill) => skill.slug);
  const manifest = buildManifest(result.report, {
    includeDisabled: options.includeDisabled,
    skills,
    ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
  });
  const files = new Map<string, string>([
    ["team.md", result.teamMarkdown],
    ["REPORT.md", renderReport(manifest)],
    ["manifest.json", `${JSON.stringify(manifest, null, 2)}\n`],
  ]);
  if (result.report.mcpServers.length) {
    const servers = Object.fromEntries(result.report.mcpServers.map((server) => [server.name, { ...server.spec, enabled: false }]));
    files.set("mcp-servers.json", `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
  }
  for (const skill of result.skillFiles) {
    for (const file of skill.files) files.set(`skills/${skill.slug}/${file.file}`, file.content);
  }

  // Final guard over the exact bytes about to be written.
  const tripped = [...files].filter(([, content]) => scanText(content).length > 0).map(([path]) => path);
  if (tripped.length) {
    throw new Error(`Aborted before writing: output matched a secret or personal-data pattern in ${tripped.join(", ")}`);
  }

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  rmSync(join(outDir, "skills"), { recursive: true, force: true });
  for (const [path, content] of files) {
    const target = join(outDir, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, content, { mode: 0o600 });
  }
  return { outDir, files: [...files.keys()] };
}
