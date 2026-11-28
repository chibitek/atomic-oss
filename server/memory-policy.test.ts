import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ALLOWED_MEMORY_BACKENDS, BLOCKED_HERMES_MEMORY_PLUGINS } from "./memory-policy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// What Atomic ships: app, server, engines, bundled resources and skills.
// Planning docs under docs/ are history, not something Atomic installs.
const SHIPPED = ["server", "src", "shared", "electron", "companion", "vscode", "apps", "resources", "skills", "paw-seed", "scripts", "native", "cloudflare", "deploy", "supabase", "public"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "release", "third_party", "ui-library"]);
const SKIP_FILES = new Set(["server/memory-policy.ts", "server/memory-policy.test.ts"]);
const TEXT = /\.(ts|tsx|js|mjs|cjs|json|ya?ml|toml|py|sh|ps1|md|html|txt|swift|kt)$/;

/** Third-party memory that must never be installed, configured, recommended
 * or health-checked again (owner rule 2026-10-24, server/memory-policy.ts). */
const FORBIDDEN: Array<[string, RegExp]> = [
  ["community Nexus Memory plugin repo", /Neboy72|nexus-memory\.git/i],
  ["community Nexus Memory data dir", /\.nexus-memory\b|plugin-venv/],
  ["community Nexus Memory health notice", /Nexus Memory is not working/i],
  ["local Qdrant vector store", /\bqdrant\b|localhost:6333/i],
  ["third-party memory SDKs", /\b(mem0ai|honcho-ai|supermemory|zep-cloud|letta-client)\b/i],
];

function walk(dir: string, out: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) walk(path, out);
    else if (stat.isFile() && stat.size < 2_000_000 && TEXT.test(name)) out.push(path);
  }
}

describe("memory policy", () => {
  it("allows only Chibitek Nexus, PAW and Omi", () => {
    expect([...ALLOWED_MEMORY_BACKENDS].sort()).toEqual(["chibitek-nexus", "omi", "paw"]);
  });

  it("blocks the community Nexus Memory plugin in Hermes sessions", () => {
    expect(BLOCKED_HERMES_MEMORY_PLUGINS).toContain("nexus");
    expect(BLOCKED_HERMES_MEMORY_PLUGINS).toContain("nexus-memory");
  });

  it("ships no installer, config, recommendation or health notice for third-party memory", () => {
    const files: string[] = [join(ROOT, "package.json")];
    for (const dir of SHIPPED) walk(join(ROOT, dir), files);
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file).split("\\").join("/");
      if (SKIP_FILES.has(rel)) continue;
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of FORBIDDEN) if (pattern.test(text)) hits.push(`${rel}: ${what}`);
    }
    expect(files.length).toBeGreaterThan(500);
    expect(hits).toEqual([]);
  });
});
