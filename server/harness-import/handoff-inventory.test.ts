import { rmSync } from "node:fs";
import { relative, sep } from "node:path";
import * as fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { convertForApp } from "./apply.ts";
import { convertHarness } from "./convert.ts";
import { readGrokBackup, RECURRING_JOBS_MEMORY } from "./grokbot.ts";
import { CANARY, FAKE, IDS, makeGrokFixture } from "./test-fixtures.ts";

/** Recorded paths in one spelling, so the allowlists read the same on Windows. */
const posixPath = (path: string) => path.split(sep).join("/");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const fixture = () => {
  const root = makeGrokFixture();
  roots.push(root);
  return root;
};

describe("scheduled-comms handoff inventory", () => {
  it("is read only when asked, and nothing else in that folder ever is", () => {
    const root = fixture();
    const touched: string[] = [];
    const recording = { ...fs, readFileSync: ((path: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      touched.push(posixPath(relative(root, String(path))));
      return (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.readFileSync };
    readGrokBackup(root, { fs: recording });
    expect(touched.filter((path) => path.startsWith("scheduled-comms-handoff"))).toEqual([]);
    const source = readGrokBackup(root, { fs: recording, handoffInventory: true });
    expect(touched.filter((path) => path.startsWith("scheduled-comms-handoff"))).toEqual(["scheduled-comms-handoff/inventory.json"]);
    expect(JSON.stringify(source)).not.toContain(CANARY);
  });

  it("notes where each job delivered, with credentials replaced", () => {
    const { pkg, report } = convertForApp(fixture());
    const nightly = pkg.package.routines!.find((routine) => routine.key === "engineering-nightly-check")!;
    expect(nightly.prompt).toMatch(/In Grok Bot, this job delivered its result to: the build dashboard \(token \$\{GITHUB_TOKEN\w*\}\)\.$/);
    expect(JSON.stringify(pkg)).not.toContain(FAKE["github-token"]);
    expect(report.secretRefs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "routine", name: "Nightly check", field: "delivery" })]));
    const other = pkg.package.routines!.find((routine) => routine.key === "engineering-old-job")!;
    expect(other.prompt).not.toContain("delivered its result");
  });

  it("gives recurring jobs without an automation to their owner's memory, or to the Chief of Staff", () => {
    const { memory, report } = convertForApp(fixture());
    const chief = report.bots.find((bot) => bot.chiefOfStaff)!;
    const note = memory.find((entry) => entry.botKey === chief.key)!.files.find((file) => file.path === `memory/${RECURRING_JOBS_MEMORY}`)!;
    expect(note.content).toContain("## Monthly security HTML");
    expect(note.content).toContain("- When: First Friday each month");
    expect(note.content).toContain("## Weekly SOC report");
    expect(note.content).toContain("ask the person before scheduling one");
    const research = report.bots.find((bot) => bot.sourceId === IDS.research)!;
    expect(memory.find((entry) => entry.botKey === research.key)?.files.some((file) => file.path.endsWith(RECURRING_JOBS_MEMORY)) ?? false).toBe(false);
  });

  it("leaves the command-line review folder as it was", () => {
    const { pkg, memory } = convertHarness(readGrokBackup(fixture()));
    expect(JSON.stringify(pkg)).not.toContain("delivered its result");
    expect(memory).toEqual([]);
  });
});
