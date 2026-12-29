import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { DATA_DIR, loadConfig, parseConfigPatch, parseStoredConfig, providerReloadKeys, saveConfig } from "./config.ts";
import { defaultIcmPath, expandIcmPath, resolveIcmPath, icmAboutMeSummary, icmInstruction, icmStatus, icmSystemPrompt } from "./icm-context.ts";
import { buildSystemPrompt } from "./system-prompt.ts";

const SECRET = "icm-fixture-secret-value";

function fixtureHome(withIcm: boolean): string {
  const home = mkdtempSync(join(tmpdir(), "atomic-icm-home-"));
  if (withIcm) {
    const root = join(home, "workspace", "ICM");
    mkdirSync(join(root, "secrets"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Layer 0\nLAYER0-CONTENT\n");
    writeFileSync(join(root, "CONTEXT.md"), "# Layer 1\nLAYER1-CONTENT\n");
    writeFileSync(join(root, "secrets", "api-keys.md"), SECRET);
  }
  return home;
}

describe("ICM folder resolution", () => {
  it("defaults to ~/workspace/ICM and expands ~ and relative paths from the home folder", () => {
    const home = resolve("/home/fixture");
    expect(defaultIcmPath(home)).toBe(join(home, "workspace", "ICM"));
    expect(expandIcmPath(undefined, home)).toBe(join(home, "workspace", "ICM"));
    expect(expandIcmPath("  ", home)).toBe(join(home, "workspace", "ICM"));
    expect(expandIcmPath("~", home)).toBe(home);
    expect(expandIcmPath("~/notes/ICM", home)).toBe(join(home, "notes", "ICM"));
    expect(expandIcmPath("~\\notes", home)).toBe(join(home, "notes"));
    expect(expandIcmPath("notes/ICM", home)).toBe(join(home, "notes", "ICM"));
    const absolute = resolve("/srv/context");
    expect(expandIcmPath(absolute, home)).toBe(absolute);
  });
});

describe("ICM shared instruction", () => {
  it("is added when the folder exists and names Layer 0, Layer 1 and the routing rule", () => {
    const home = fixtureHome(true);
    try {
      const folder = join(home, "workspace", "ICM");
      const text = icmSystemPrompt({}, home);
      expect(text).toBe(icmInstruction(folder));
      expect(text).toContain(JSON.stringify(join(folder, "CLAUDE.md")));
      expect(text).toContain(JSON.stringify(join(folder, "CONTEXT.md")));
      expect(text).toContain("Layer 2");
      expect(text).toContain("Do not load other workspaces");
      expect(icmStatus({}, home)).toEqual({ enabled: true, path: folder, defaultPath: folder, found: true, exists: true });
      expect(text).toContain("do not create, rewrite, move or restructure it");
      expect(text).toContain("save a backup copy of that file first");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("is absent when the folder is missing or ICM is switched off", () => {
    const empty = fixtureHome(false);
    const present = fixtureHome(true);
    try {
      expect(icmSystemPrompt({}, empty)).toBe("");
      expect(icmStatus({}, empty)).toMatchObject({ found: false, exists: false });
      // a folder without a CLAUDE.md or CONTEXT.md is not an ICM workspace
      // yet, but it is there: setup must not build over it
      mkdirSync(join(empty, "workspace", "ICM"), { recursive: true });
      expect(icmSystemPrompt({}, empty)).toBe("");
      expect(icmStatus({}, empty)).toMatchObject({ found: false, exists: true });
      expect(icmSystemPrompt({ icm: { enabled: false } }, present)).toBe("");
      expect(icmStatus({ icm: { enabled: false } }, present).enabled).toBe(false);
      expect(icmSystemPrompt({ icm: { path: "~/elsewhere" } }, present)).toBe("");
    } finally {
      rmSync(empty, { recursive: true, force: true });
      rmSync(present, { recursive: true, force: true });
    }
  });

  it("follows a custom folder", () => {
    const home = fixtureHome(false);
    try {
      const custom = join(home, "Documents", "brain");
      mkdirSync(custom, { recursive: true });
      writeFileSync(join(custom, "CONTEXT.md"), "router");
      expect(icmSystemPrompt({ icm: { path: "~/Documents/brain" } }, home)).toContain(JSON.stringify(join(custom, "CONTEXT.md")));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("never carries file contents, and points at secrets/ only to forbid it", () => {
    const home = fixtureHome(true);
    try {
      const text = icmSystemPrompt({}, home);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("api-keys.md");
      expect(text).not.toContain("LAYER0-CONTENT");
      expect(text).not.toContain("LAYER1-CONTENT");
      const secretsMentions = text.split(". ").filter((sentence) => sentence.includes("secrets"));
      expect(secretsMentions).toHaveLength(1);
      expect(secretsMentions[0]).toMatch(/^Never open, list or read anything in /);
      expect(text).not.toMatch(/[–—]/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rides in the stable half of the prompt every driver receives", () => {
    const home = fixtureHome(true);
    try {
      const built = buildSystemPrompt("You are Kiwi.", "", [
        { id: "icm", label: "Shared context (ICM)", text: icmSystemPrompt({}, home) },
        { id: "memory", label: "Memory", text: " Likes tea." },
      ]);
      expect(built.stable).toContain("Shared context (ICM)");
      expect(built.volatile).not.toContain("ICM");
      expect(built.sections.map((section) => section.id)).toContain("icm");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

/** Every file under root with its bytes and mtime, for byte-for-byte checks. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const stat = statSync(path);
    out[path] = entry.isFile() ? `${stat.mtimeMs}:${readFileSync(path, "base64")}` : `dir:${stat.mtimeMs}`;
  }
  return out;
}

describe("an existing ICM folder", () => {
  it("is left byte for byte as it was, with no pointer files written", () => {
    const home = fixtureHome(true);
    try {
      for (const [dir, file] of [[".claude", "CLAUDE.md"], [".codex", "AGENTS.md"], [".gemini", "GEMINI.md"]]) {
        mkdirSync(join(home, dir), { recursive: true });
        writeFileSync(join(home, dir, file), `existing ${file} pointer\n`);
      }
      const before = snapshot(home);
      for (let i = 0; i < 3; i++) {
        icmStatus({}, home);
        icmSystemPrompt({}, home);
        icmSystemPrompt({ icm: { enabled: false } }, home);
      }
      expect(snapshot(home)).toEqual(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("adds its section once per prompt, however often a prompt is built", () => {
    const home = fixtureHome(true);
    try {
      const texts = Array.from({ length: 3 }, () => buildSystemPrompt("You are Kiwi.", "", [
        { id: "icm", label: "Shared context (ICM)", text: icmSystemPrompt({}, home) },
      ]).text);
      expect(new Set(texts).size).toBe(1);
      expect(texts[0]!.split("Shared context (ICM)")).toHaveLength(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("About me from ICM Layer 0", () => {
  const layer0 = "# CLAUDE.md\n\nIntro line.\n\n## Folder structure\ntree\n\n## Who I am\n- Fixture Person, test pilot.\n- Works on fixtures.\n\n### Detail\nnot included\n\n## Hard constraints\n1. none\n";
  const withLayer0 = (text: string) => {
    const home = fixtureHome(true);
    writeFileSync(join(home, "workspace", "ICM", "CLAUDE.md"), text);
    return home;
  };

  it("summarizes only the Who I am section", () => {
    const home = withLayer0(layer0);
    try {
      expect(icmAboutMeSummary(join(home, "workspace", "ICM"))).toBe("- Fixture Person, test pilot.\n- Works on fixtures.");
      writeFileSync(join(home, "workspace", "ICM", "CLAUDE.md"), `## Who I am\n${"x".repeat(40)}\n`.repeat(1) + `${"line of text\n".repeat(300)}`);
      expect(icmAboutMeSummary(join(home, "workspace", "ICM")).length).toBeLessThanOrEqual(1_500);
      writeFileSync(join(home, "workspace", "ICM", "CLAUDE.md"), "# Layer 0\nno identity section\n");
      expect(icmAboutMeSummary(join(home, "workspace", "ICM"))).toBe("");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("persists beside the rest of the profile", () => {
    const path = join(DATA_DIR, "config.json");
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(path, JSON.stringify({ profile: { name: "Fixture", email: "f@example.test" } }));
    try {
      saveConfig({ profile: { aboutMe: "From ICM" }, icm: { aboutMePrefilled: true } });
      const disk = JSON.parse(readFileSync(path, "utf8"));
      expect(disk.profile).toEqual({ name: "Fixture", email: "f@example.test", aboutMe: "From ICM" });
      expect(parseStoredConfig(disk).icm).toEqual({ aboutMePrefilled: true });
    } finally {
      rmSync(path, { force: true });
    }
  });
});

describe("ICM setting", () => {
  it("parses, persists and keeps the provider fleet running", () => {
    expect(parseConfigPatch({ icm: { enabled: false, path: " ~/ICM " } })).toEqual({ icm: { enabled: false, path: "~/ICM" } });
    expect(() => parseConfigPatch({ icm: { path: "bad\npath" } })).toThrow();
    expect(() => parseConfigPatch({ icm: { unknown: true } })).toThrow();
    expect(providerReloadKeys({ icm: { enabled: false } })).toEqual([]);

    const path = join(DATA_DIR, "config.json");
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(path, JSON.stringify({ profile: { name: "Fixture" } }));
    try {
      saveConfig({ icm: { path: "~/Documents/ICM" } });
      saveConfig({ icm: { enabled: false } });
      const disk = JSON.parse(readFileSync(path, "utf8"));
      expect(disk.icm).toEqual({ path: "~/Documents/ICM", enabled: false });
      expect(disk.profile).toEqual({ name: "Fixture" });
      expect(parseStoredConfig(disk).icm).toEqual({ path: "~/Documents/ICM", enabled: false });
      expect(loadConfig().icm).toEqual({ path: "~/Documents/ICM", enabled: false });
    } finally {
      rmSync(path, { force: true });
    }
  });
});

describe("finding an existing ICM folder", () => {
  const seedIcm = (root: string) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Layer 0\n");
  };

  it("finds a folder named in an AI tool pointer file and leaves that file untouched", () => {
    const home = mkdtempSync(join(tmpdir(), "atomic-icm-home-"));
    const elsewhere = join(home, "notes", "ICM");
    seedIcm(elsewhere);
    mkdirSync(join(home, ".claude"), { recursive: true });
    const pointer = "Read these first:\n- `~/notes/ICM/CLAUDE.md` for identity\n";
    writeFileSync(join(home, ".claude", "CLAUDE.md"), pointer);
    expect(resolveIcmPath({}, home)).toBe(elsewhere);
    expect(icmStatus({}, home)).toMatchObject({ path: elsewhere, found: true, exists: true });
    expect(icmSystemPrompt({}, home)).toContain(JSON.stringify(elsewhere));
    expect(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8")).toBe(pointer);
    rmSync(home, { recursive: true, force: true });
  });

  it("finds one in a common folder, prefers the default, and lets a Settings path win", () => {
    const home = mkdtempSync(join(tmpdir(), "atomic-icm-home-"));
    seedIcm(join(home, "Documents", "ICM"));
    expect(resolveIcmPath({}, home)).toBe(join(home, "Documents", "ICM"));
    seedIcm(join(home, "workspace", "ICM"));
    expect(resolveIcmPath({}, home)).toBe(join(home, "workspace", "ICM"));
    expect(resolveIcmPath({ icm: { path: "~/elsewhere" } }, home)).toBe(join(home, "elsewhere"));
    rmSync(home, { recursive: true, force: true });
  });

  it("offers setup only when nothing is found anywhere", () => {
    const home = mkdtempSync(join(tmpdir(), "atomic-icm-home-"));
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "AGENTS.md"), "See ~/gone/ICM/CLAUDE.md\n");
    expect(icmStatus({}, home)).toMatchObject({ path: defaultIcmPath(home), found: false, exists: false });
    expect(icmSystemPrompt({}, home)).toBe("");
    rmSync(home, { recursive: true, force: true });
  });
});
