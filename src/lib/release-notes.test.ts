import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RELEASE_NOTES, compareVersions, notesSince } from "./release-notes";
import { notesForLaunch } from "../components/WhatsNewDialog";

describe("release notes", () => {
  it("has notes for the version being built, so an update never opens an empty What's new", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    expect(compareVersions(RELEASE_NOTES[0]!.version, pkg.version), `add a RELEASE_NOTES entry for ${pkg.version} or the next release`).toBeGreaterThanOrEqual(0);
  });

  it("keeps entries unique, newest first, and never empty", () => {
    const versions = RELEASE_NOTES.map((entry) => entry.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort((a, b) => compareVersions(b, a))).toEqual(versions);
    for (const entry of RELEASE_NOTES) expect((entry.added?.length ?? 0) + (entry.improved?.length ?? 0) + (entry.fixed?.length ?? 0)).toBeGreaterThan(0);
  });

  it("shows every release since the one last opened, and only the current one on a first launch", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(notesSince("0.1.100", "0.1.102").map((entry) => entry.version)).toEqual(["0.1.102", "0.1.101"]);
    expect(notesForLaunch("0.1.102", "0.1.102")).toEqual([]);
    expect(notesForLaunch("0.1.102", null).map((entry) => entry.version)).toEqual(["0.1.102"]);
    expect(notesForLaunch("dev", null)).toEqual([]);
  });
});
