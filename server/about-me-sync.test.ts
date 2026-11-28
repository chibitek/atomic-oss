import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AboutMeSync, reconcileAboutMe } from "./about-me-sync.ts";

describe("reconcileAboutMe", () => {
  it("fills empty sides, carries one edit everywhere, and stops on two", () => {
    expect(reconcileAboutMe({ atomic: "", paw: "A", nexus: "" }, {})).toEqual({ writes: { atomic: "A", nexus: "A" }, seen: { atomic: "A", paw: "A", nexus: "A" }, conflict: [] });
    const seen = { atomic: "A", paw: "A", nexus: "A" };
    expect(reconcileAboutMe({ atomic: "A", paw: "A", nexus: "B" }, seen).writes).toEqual({ atomic: "B", paw: "B" });
    expect(reconcileAboutMe({ atomic: "C", paw: "A", nexus: "B" }, seen)).toEqual({ writes: {}, seen, conflict: ["atomic", "paw", "nexus"] });
  });

  it("never treats the PAW starter template as the person's About me", () => {
    const template = "# About me\n\n- **Name:** (fill in)\n";
    expect(reconcileAboutMe({ atomic: "", paw: template, nexus: "" }, {})).toEqual({ writes: {}, seen: {}, conflict: [] });
    expect(reconcileAboutMe({ atomic: "Mine", paw: template }, {}).writes).toEqual({ paw: "Mine" });
  });

  it("carries a clear made in Settings to the other sides, and refills a side that only read back blank", () => {
    const seen = { atomic: "A", paw: "A", nexus: "A" };
    expect(reconcileAboutMe({ atomic: "", paw: "A", nexus: "A" }, seen)).toEqual({ writes: { paw: "", nexus: "" }, seen: { atomic: "", paw: "", nexus: "" }, conflict: [] });
    expect(reconcileAboutMe({ atomic: "", paw: "B", nexus: "A" }, seen).conflict).toEqual(["paw", "nexus"]);
    expect(reconcileAboutMe({ atomic: "A", paw: "", nexus: "A" }, seen).writes).toEqual({ paw: "A" });
    expect(reconcileAboutMe({ atomic: "A", paw: "A", nexus: "" }, seen).writes).toEqual({ nexus: "A" });
  });

  it("asks before a side seen for the first time overwrites the others", () => {
    expect(reconcileAboutMe({ atomic: "A", paw: "A", nexus: "N" }, { atomic: "A", paw: "A" }).conflict).toEqual(["atomic", "paw", "nexus"]);
    // ...but a first-seen side that agrees, or fills an empty one, is fine
    expect(reconcileAboutMe({ atomic: "", paw: "", nexus: "N" }, {}).writes).toEqual({ atomic: "N", paw: "N" });
  });

  it("an unreachable side keeps its old seen text and catches up later", () => {
    const first = reconcileAboutMe({ atomic: "B", paw: "A" }, { atomic: "A", paw: "A", nexus: "A" });
    expect(first.seen).toEqual({ atomic: "B", paw: "B", nexus: "A" });
    expect(reconcileAboutMe({ atomic: "B", paw: "B", nexus: "A" }, first.seen).writes).toEqual({ nexus: "B" });
  });

  it("an ICM Who I am fills everything only when all sides are empty, and a profile holding it follows", () => {
    expect(reconcileAboutMe({ atomic: "", paw: "" }, {}, "- From ICM").writes).toEqual({ atomic: "- From ICM", paw: "- From ICM" });
    expect(reconcileAboutMe({ atomic: "- From ICM", paw: "Mine" }, {}, "- From ICM").writes).toEqual({ atomic: "Mine" });
  });
});

describe("AboutMeSync", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  function setup(texts: { atomic: string; paw: string; nexus: string }, nexusDown = false) {
    const dataDir = mkdtempSync(join(tmpdir(), "about-me-sync-"));
    dirs.push(dataDir);
    const changed = vi.fn();
    const nexus = {
      get: vi.fn(async () => { if (nexusDown) throw new Error("offline"); return texts.nexus; }),
      set: vi.fn(async (text: string) => { texts.nexus = text; }),
    };
    const deps = {
      dataDir,
      profile: { get: () => texts.atomic, set: (text: string) => { texts.atomic = text; } },
      paw: () => ({ get: () => texts.paw, set: (text: string) => { texts.paw = text; } }),
      nexus: () => nexus,
      legacy: () => "",
      changed,
    };
    return { sync: new AboutMeSync(deps), deps, nexus, changed };
  }

  it("pulls Nexus into an empty Atomic and PAW, and pushes a later edit back", async () => {
    const texts = { atomic: "", paw: "", nexus: "From Nexus" };
    const { sync, nexus } = setup(texts);
    expect(await sync.all(0)).toBe(true);
    expect(texts).toEqual({ atomic: "From Nexus", paw: "From Nexus", nexus: "From Nexus" });
    texts.atomic = "Edited in Atomic";
    await sync.all(0);
    expect(nexus.set).toHaveBeenLastCalledWith("Edited in Atomic");
    expect(texts.paw).toBe("Edited in Atomic");
  });

  it("remembers what each side held across a restart", async () => {
    const texts = { atomic: "A", paw: "A", nexus: "A" };
    const { deps } = setup(texts);
    await new AboutMeSync(deps).all(0);
    texts.paw = "Edited in PAW";
    await new AboutMeSync(deps).all(0);
    expect(texts).toEqual({ atomic: "Edited in PAW", paw: "Edited in PAW", nexus: "Edited in PAW" });
  });

  it("shows a disagreement and writes nothing until the person picks", async () => {
    const texts = { atomic: "", paw: "PAW words", nexus: "Nexus words" };
    const { sync, nexus, changed } = setup(texts);
    await sync.all(0);
    expect(sync.conflict()).toEqual({ paw: "PAW words", nexus: "Nexus words" });
    expect(texts.atomic).toBe("");
    expect(nexus.set).not.toHaveBeenCalled();
    // a pass that cannot see Nexus keeps the choice on screen
    sync.local();
    expect(sync.conflict()).toEqual({ paw: "PAW words", nexus: "Nexus words" });
    expect(await sync.resolve("__proto__")).toBe(false);
    expect(await sync.resolve("nexus")).toBe(true);
    expect(texts).toEqual({ atomic: "Nexus words", paw: "Nexus words", nexus: "Nexus words" });
    expect(sync.conflict()).toEqual({});
    expect(changed).toHaveBeenCalled();
  });

  it("still syncs Atomic and PAW when Nexus is unreachable", async () => {
    const texts = { atomic: "Mine", paw: "", nexus: "" };
    const { sync, nexus } = setup(texts, true);
    await sync.all(0);
    expect(texts.paw).toBe("Mine");
    expect(nexus.set).not.toHaveBeenCalled();
  });
});
