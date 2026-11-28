// ICM (Interpretable Context Methodology): a layered folder of markdown the
// user keeps as the single source of truth for who they are and how they
// work. Layer 0 is the root CLAUDE.md, Layer 1 the root CONTEXT.md router,
// Layer 2 a workspace's CONTEXT.md and Layer 3 its docs/. When the folder is
// on this machine every bot, whatever its engine, gets one short instruction
// telling it how to read the folder. The server never writes anything in the
// folder. For the instruction it only checks that the folder and its two root
// files exist; the one file it reads is Layer 0 (root CLAUDE.md), once, to
// fill an empty About me from its "Who I am" section. Nothing under secrets/
// is ever opened, and an existing
// workspace is never created over, rewritten or restructured. No tool pointer
// file (~/.claude/CLAUDE.md and the like) is written either: this instruction
// is the pointer, for every engine.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export interface IcmConfig {
  enabled?: boolean;
  path?: string;
  /** About me was filled from Layer 0 once, or the person had their own. */
  aboutMePrefilled?: boolean;
}

export interface IcmStatus {
  /** Off only when the person switched it off. */
  enabled: boolean;
  /** The folder in use, already expanded. */
  path: string;
  /** Where the folder lives when no path is set. */
  defaultPath: string;
  /** The folder holds a root CLAUDE.md or CONTEXT.md. */
  found: boolean;
  /** Something already sits at the path, even without those files. Setup is
   * offered only when this is false, so it never builds over a folder. */
  exists: boolean;
}

export function defaultIcmPath(home: string = homedir()): string {
  return join(home, "workspace", "ICM");
}

/** "" means the default. A leading ~ is the home folder on every OS; a
 * relative path is taken from the home folder, never from the server's cwd. */
export function expandIcmPath(raw: string | undefined, home: string = homedir()): string {
  const value = raw?.trim() ?? "";
  if (!value) return defaultIcmPath(home);
  if (value === "~") return resolve(home);
  if (value.startsWith("~/") || value.startsWith("~\\")) return resolve(home, value.slice(2));
  return isAbsolute(value) ? resolve(value) : resolve(home, value);
}

// Where an ICM folder usually lives when no path is set. The pointer files
// the ICM builder writes for each tool name the folder, so they are read
// (never written) to find one kept somewhere other than the default.
const POINTER_FILES = [
  [".claude", "CLAUDE.md"],
  [".codex", "AGENTS.md"],
  [".gemini", "GEMINI.md"],
];
const COMMON_FOLDERS = [["ICM"], ["Documents", "ICM"], ["workspace", "icm"]];
/** A path in a pointer file that ends at a folder named ICM, e.g.
 * `~/workspace/ICM/CLAUDE.md` or `/Users/me/notes/ICM`. */
const POINTED_ICM = /(~[\\/]|\/|[A-Za-z]:[\\/])[^\s`'"()<>]*?[\\/]ICM(?=[\\/]|\b)/gi;

function pointedIcmFolders(home: string): string[] {
  const found: string[] = [];
  for (const parts of POINTER_FILES) {
    let text = "";
    try {
      text = readFileSync(join(home, ...parts), "utf8").slice(0, 64_000);
    } catch {
      continue;
    }
    for (const match of text.matchAll(POINTED_ICM)) found.push(expandIcmPath(match[0], home));
  }
  return found;
}

/** The folder to use: the path set in Settings, else the first existing ICM
 * among the default location, folders named in the user's AI tool pointer
 * files, and a few common places. Only reads; falls back to the default. */
export function resolveIcmPath(cfg: { icm?: IcmConfig }, home: string = homedir()): string {
  if (cfg.icm?.path?.trim()) return expandIcmPath(cfg.icm.path, home);
  const candidates = [defaultIcmPath(home), ...pointedIcmFolders(home), ...COMMON_FOLDERS.map((parts) => join(home, ...parts))];
  return candidates.find(icmFolderPresent) ?? defaultIcmPath(home);
}

export function icmEnabled(cfg: { icm?: IcmConfig }): boolean {
  return cfg.icm?.enabled !== false;
}

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A folder counts as an ICM workspace once it has a Layer 0 or Layer 1 file. */
export function icmFolderPresent(folder: string): boolean {
  return isFile(join(folder, "CLAUDE.md")) || isFile(join(folder, "CONTEXT.md"));
}

export function icmStatus(cfg: { icm?: IcmConfig }, home: string = homedir()): IcmStatus {
  const path = resolveIcmPath(cfg, home);
  const found = icmFolderPresent(path);
  return { enabled: icmEnabled(cfg), path, defaultPath: defaultIcmPath(home), found, exists: found || exists(path) };
}

/** The shared instruction for a folder known to be present. */
export function icmInstruction(folder: string): string {
  return (
    `\n\nShared context (ICM): the user keeps their AI context in the folder ${JSON.stringify(folder)}.` +
    ` Before non-trivial work, read ${JSON.stringify(join(folder, "CLAUDE.md"))} (Layer 0: who they are and the rules that always apply)` +
    ` and ${JSON.stringify(join(folder, "CONTEXT.md"))} (Layer 1: which workspace handles which task).` +
    " Follow that router to the one workspace the task needs and read its CONTEXT.md (Layer 2) only then." +
    " Open that workspace's docs/ reference files (Layer 3) by path, only when the task needs them." +
    " Do not load other workspaces." +
    ` Never open, list or read anything in ${JSON.stringify(join(folder, "secrets"))}.` +
    " The folder is the user's own and already set up: do not create, rewrite, move or restructure it or its files, and do not run a setup over it." +
    " Change a file there only when the user explicitly asks and confirms, and save a backup copy of that file first." +
    " If a file is missing or you cannot reach the folder, continue without it.\n"
  );
}

/** "" when ICM is off or the folder is not on this machine. */
export function icmSystemPrompt(cfg: { icm?: IcmConfig }, home: string = homedir()): string {
  if (!icmEnabled(cfg)) return "";
  const folder = resolveIcmPath(cfg, home);
  return icmFolderPresent(folder) ? icmInstruction(folder) : "";
}

const ABOUT_ME_MAX_CHARS = 1_500;
const ABOUT_ME_HEADINGS = [/^#{2,3}\s+who i am\b/i, /^#{2,3}\s+about me\b/i];

/** The "Who I am" (or "About me") section of Layer 0, trimmed to a short
 * summary, or "" when the file or the section is missing. Reads CLAUDE.md
 * only. */
export function icmAboutMeSummary(folder: string): string {
  let text: string;
  try {
    text = readFileSync(join(folder, "CLAUDE.md"), "utf8");
  } catch {
    return "";
  }
  const lines = text.split(/\r?\n/);
  for (const heading of ABOUT_ME_HEADINGS) {
    const start = lines.findIndex((line) => heading.test(line.trim()));
    if (start < 0) continue;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^#{1,3}\s/.test(line));
    const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!body) continue;
    if (body.length <= ABOUT_ME_MAX_CHARS) return body;
    const cut = body.slice(0, ABOUT_ME_MAX_CHARS);
    const lineEnd = cut.lastIndexOf("\n");
    return (lineEnd > ABOUT_ME_MAX_CHARS / 2 ? cut.slice(0, lineEnd) : cut).trim();
  }
  return "";
}
