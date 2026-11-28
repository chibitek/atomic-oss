import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { collectCopyFiles, COPY_GATE_PATHS, runCopyGate } from "./copy-gate.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "copy-gate-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("copy gate", () => {
  it("walks folders for copy files and skips fixtures", () => {
    const root = fixture({
      "docs/a.md": "Plain.",
      "docs/b.html": "<p>Plain.</p>",
      "docs/c.ts": "const x = 1;",
      "docs/fixtures/bad.md": "robust",
    });
    expect(collectCopyFiles(root, ["docs"])).toEqual(["docs/a.md", "docs/b.html"]);
    expect(collectCopyFiles(root, [join(root, "docs/a.md")])).toEqual(["docs/a.md"]);
    expect(() => collectCopyFiles(root, ["missing.md"])).toThrow(/no such file or folder: missing.md/);
  });

  it("fails on errors, and on warnings only when strict", () => {
    const root = fixture({ "bad.md": "A seamless tool.", "warn.md": "It is faster, smarter, and better.", "good.md": "Run the tests." });
    expect(runCopyGate({ root, paths: ["bad.md"] }).failed).toBe(true);
    expect(runCopyGate({ root, paths: ["warn.md"] }).failed).toBe(false);
    expect(runCopyGate({ root, paths: ["warn.md"], strict: true }).failed).toBe(true);
    expect(runCopyGate({ root, paths: ["good.md"], strict: true })).toMatchObject({ failed: false, errors: 0, warnings: 0 });
  });

  it("passes the house docs it guards, strictly", () => {
    const result = runCopyGate({ root: repoRoot, paths: COPY_GATE_PATHS, strict: true });
    const problems = result.files.flatMap((file) => file.report.findings.map((finding) => `${file.path}:${finding.line} ${finding.rule} ${finding.match}`));
    expect(problems).toEqual([]);
    expect(result.files.length).toBeGreaterThanOrEqual(6);
  });
});
