import { describe, expect, it } from "vitest";

import { join } from "node:path";

import { appBundleBinDirs, detectCliPaths, windowsInstallDirs, type CliDetectHost } from "./env-path.ts";

// A fake disk: every path in `files` exists, and so does every parent folder.
// Lookups accept either separator, so a Windows host's C:\\npm\\codex.CMD
// finds the C:/npm/codex.CMD entry.
function host(files: string[], overrides: Partial<CliDetectHost> = {}): CliDetectHost {
  const present = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 2; i <= parts.length; i++) present.add(parts.slice(0, i).join("/"));
  }
  return {
    platform: "darwin",
    pathDirs: ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin", "/Users/e/.local/bin"],
    extensions: [""],
    appRoots: ["/Applications", "/Users/e/Applications"],
    exists: (path) => present.has(path.replaceAll("\\", "/")),
    list: (dir) => [...new Set([...present]
      .filter((path) => path.startsWith(`${dir}/`))
      .map((path) => path.slice(dir.length + 1).split("/")[0]!))],
    ...overrides,
  };
}

describe("CLI auto-detect", () => {
  it("finds an engine's binary on PATH and the known install folders, PATH order first", () => {
    const disk = host(["/Users/e/.local/bin/claude", "/opt/homebrew/bin/claude"]);
    expect(detectCliPaths("claude", disk)).toEqual(["/opt/homebrew/bin/claude", "/Users/e/.local/bin/claude"]);
    expect(detectCliPaths("codex", disk)).toEqual([]);
  });

  it("adds a CLI shipped inside an app bundle after the PATH matches", () => {
    const disk = host([
      "/usr/local/bin/agy",
      "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
      "/Users/e/Applications/Tool.app/Contents/Resources/bin/agy",
      // the app's own executable is never offered as its CLI
      "/Applications/Codex.app/Contents/MacOS/codex",
    ]);
    expect(detectCliPaths("agy", disk)).toEqual([
      "/usr/local/bin/agy",
      "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
      "/Users/e/Applications/Tool.app/Contents/Resources/bin/agy",
    ]);
    expect(detectCliPaths("codex", disk)).toEqual([]);
  });

  it("looks in app bundles only on macOS, and survives an unreadable Applications folder", () => {
    const files = ["/Applications/Antigravity.app/Contents/Resources/app/bin/agy"];
    expect(appBundleBinDirs(host(files, { platform: "linux" }))).toEqual([]);
    expect(detectCliPaths("agy", host(files, { list: () => { throw new Error("EACCES"); } }))).toEqual([]);
  });

  it("uses PATHEXT on Windows and echoes a path the person typed", () => {
    const disk = host(["C:/npm/codex.CMD"], { platform: "win32", pathDirs: ["C:/npm"], extensions: [".EXE", ".CMD"], appRoots: [] });
    expect(detectCliPaths("codex", disk)).toEqual(["C:\\npm\\codex.CMD"]);
    expect(detectCliPaths("/opt/tools/kimi", disk)).toEqual(["/opt/tools/kimi"]);
    expect(detectCliPaths("bad\nname", disk)).toEqual([]);
    expect(detectCliPaths("", disk)).toEqual([]);
  });

  it("finds Ollama in its Windows installer's folder even before PATH catches up", () => {
    const saved = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = "C:/Users/e/AppData/Local";
    try {
      const ollamaDir = join("C:/Users/e/AppData/Local", "Programs", "Ollama");
      expect(windowsInstallDirs()).toContain(ollamaDir);
      const disk = host(["C:/Users/e/AppData/Local/Programs/Ollama/ollama.exe"], {
        platform: "win32", pathDirs: ["C:/Windows/System32", "C:/Users/e/AppData/Local/Programs/Ollama"], extensions: [".exe", ".cmd"], appRoots: [],
      });
      expect(detectCliPaths("ollama", disk)).toEqual(["C:\\Users\\e\\AppData\\Local\\Programs\\Ollama\\ollama.exe"]);
    } finally {
      if (saved === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = saved;
    }
  });
});
