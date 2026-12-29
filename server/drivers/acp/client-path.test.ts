import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTempDir } from "../../testing/cleanup.ts";
import { resolveClientPath } from "./client-path.ts";

describe("resolveClientPath", () => {
  let scratch: string;
  let work: string;
  let linked: string;
  let elsewhere: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omb-acp-client-path-"));
    work = join(scratch, "task-scratch");
    linked = join(scratch, "repos", "atomic");
    elsewhere = join(scratch, "PAW");
    for (const dir of [work, linked, elsewhere]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(elsewhere, "notes.md"), "notes");
    writeFileSync(join(linked, "README.md"), "readme");
  });
  afterEach(async () => removeTempDir(scratch));

  const scope = (unrestricted = false) => ({ roots: [work, linked], unrestricted });

  it("lets a session use its working folder and the folders linked to the thread, including files that do not exist yet", async () => {
    expect(await resolveClientPath(join(linked, "README.md"), scope())).toContain("README.md");
    expect(await resolveClientPath(join(work, "new", "deeper", "out.txt"), scope())).toContain("out.txt");
  });

  it("keeps a session that is not on Full access out of every other folder, and says how to widen it", async () => {
    await expect(resolveClientPath(join(elsewhere, "notes.md"), scope())).rejects.toThrow(/outside the session workspace.*Full access.*link the folder/s);
    await expect(resolveClientPath(join(work, "..", "PAW", "notes.md"), scope())).rejects.toThrow(/outside the session workspace/);
  });

  it("gives Full access the reach its shell already has", async () => {
    expect(await resolveClientPath(join(elsewhere, "notes.md"), scope(true))).toContain("notes.md");
    expect(await resolveClientPath(join(elsewhere, "not-yet", "x.md"), scope(true))).toContain("x.md");
  });

  it("still insists on absolute paths on Full access", async () => {
    await expect(resolveClientPath("notes.md", scope(true))).rejects.toThrow(/must be absolute/);
    await expect(resolveClientPath(undefined, scope())).rejects.toThrow(/must be absolute/);
  });

  it("does not let a link inside a folder lead out of it", async () => {
    symlinkSync(elsewhere, join(work, "escape"));
    await expect(resolveClientPath(join(work, "escape", "notes.md"), scope())).rejects.toThrow(/outside the session workspace/);
    symlinkSync(join(linked, "README.md"), join(work, "alias.md"));
    await expect(resolveClientPath(join(work, "alias.md"), scope())).rejects.toThrow(/outside the session workspace|symbolic link/);
  });

  it("treats a root with no entries as no access", async () => {
    await expect(resolveClientPath(join(work, "a.txt"), { roots: [], unrestricted: false })).rejects.toThrow(/outside the session workspace \(none\)/);
  });
});
