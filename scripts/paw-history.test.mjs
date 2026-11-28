import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { commitMessage, DEFAULT_REPO, historyFiles, parseArgs, secretFiles } from "./paw-history.mjs";

describe("paw:history", () => {
  it("defaults to the private chibitek/paw-chibitek repo and records the approver and Mochii task", () => {
    expect(DEFAULT_REPO).toBe("chibitek/paw-chibitek");
    expect(parseArgs(["--approver", "Erick Grau", "--task", "abc", "--dry-run"])).toEqual({ approver: "Erick Grau", task: "abc", dryRun: true });
    expect(commitMessage({ message: "Warmer voice", approver: "Erick Grau", task: "https://mochii.example.invalid/tasks?task=abc" }))
      .toBe("Warmer voice\n\nApproved-by: Erick Grau\nMochii-task: https://mochii.example.invalid/tasks?task=abc");
  });

  it("records only paw.yaml, org/ and departments/, and refuses secrets", () => {
    const source = mkdtempSync(join(tmpdir(), "paw-history-"));
    try {
      for (const [path, body] of [["paw.yaml", "version: 1\n"], ["org/company.md", "Chibitek"], ["departments/creative/CONTEXT.md", "x"], ["me/about-me.md", "mine"], ["org/tools.md", "key ghp_abcdefghijklmnopqrstuvwxyz0123456789"]]) {
        mkdirSync(join(source, path, ".."), { recursive: true });
        writeFileSync(join(source, path), body);
      }
      const list = historyFiles(source);
      expect(list).toEqual(["paw.yaml", "org/company.md", "org/tools.md", "departments/creative/CONTEXT.md"]);
      expect(secretFiles(source, list)).toEqual(["org/tools.md"]);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });
});
