import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RATCHETS, collect, compare, formatBaseline, lineBudget, main, parseBaseline } from "./check-ratchets.mjs";

const ratchet = (name) => RATCHETS.find((entry) => entry.name === name);

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "omb-ratchet-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  return root;
}

describe("counters", () => {
  it("budgets a .tsx tighter than other source, and a test loosest", () => {
    expect([lineBudget("src/App.tsx"), lineBudget("server/index.ts"), lineBudget("server/index.test.ts")]).toEqual([400, 600, 1200]);
  });

  it("counts only files over their line budget", () => {
    const long = "x\n".repeat(700);
    expect(ratchet("file-size").count("server/a.ts", long)).toBe(701);
    expect(ratchet("file-size").count("server/a.test.ts", long)).toBe(0);
  });

  it("counts any in every position it is written", () => {
    const text = "const a: any = 1;\nf(x as any);\nconst b: Array<any> = [];\nlet c: any[] = [];\nconst company = 'anywhere';\n";
    expect(ratchet("any").count("a.ts", text)).toBe(4);
  });

  it("counts suppressions and skipped tests", () => {
    expect(ratchet("lint-suppression").count("a.ts", "// oxlint-disable-next-line x\n// eslint-disable y\n")).toBe(2);
    expect(ratchet("skipped-test").count("a.test.ts", "it.skip('a');\ndescribe.todo('b');\nit('c');\n")).toBe(2);
  });
});

describe("baseline", () => {
  it("round-trips through its own format, dropping zeros", () => {
    const counts = new Map([["b.ts", 2], ["a.ts", 1], ["c.ts", 0]]);
    expect(parseBaseline(formatBaseline(ratchet("any"), counts))).toEqual(new Map([["a.ts", 1], ["b.ts", 2]]));
  });

  it("fails growth and an unpruned win, passes an exact match", () => {
    const baseline = new Map([["a.ts", 2]]);
    expect(compare(new Map([["a.ts", 3]]), baseline).grown).toEqual([{ file: "a.ts", now: 3, allowed: 2 }]);
    expect(compare(new Map([["b.ts", 1]]), baseline).grown).toEqual([{ file: "b.ts", now: 1, allowed: 0 }]);
    expect(compare(new Map([["a.ts", 1]]), baseline).shrunk).toEqual([{ file: "a.ts", now: 1, allowed: 2 }]);
    expect(compare(new Map([["a.ts", 2]]), baseline)).toEqual({ grown: [], shrunk: [] });
  });
});

describe("against a repo", () => {
  // The quiet failure this guards: a wrong pathspec measures nothing and passes forever.
  it("counts tracked files and ignores untracked ones", () => {
    const root = repo({ "server/a.ts": "const a: any = 1;\n" });
    fs.writeFileSync(path.join(root, "server/b.ts"), "const b: any = 2;\n");
    expect(collect(ratchet("any"), root)).toEqual(new Map([["server/a.ts", 1]]));
  });

  it("passes on the baseline it just recorded, then fails when the count grows", () => {
    const root = repo({ "server/a.ts": "const a: any = 1;\n" });
    expect(main(["any", "--init"], root)).toBe(0);
    expect(main(["any"], root)).toBe(0);
    fs.writeFileSync(path.join(root, "server/a.ts"), "const a: any = 1;\nconst b: any = 2;\n");
    expect(main(["any"], root)).toBe(1);
    // --prune only lowers; growth still has to be fixed in the code.
    expect(main(["any", "--prune"], root)).toBe(0);
    expect(main(["any"], root)).toBe(1);
  });

  it("refuses an unknown ratchet and a bare --init", () => {
    const root = repo({ "server/a.ts": "" });
    expect(main(["nope"], root)).toBe(2);
    expect(main(["--init"], root)).toBe(2);
  });
});
