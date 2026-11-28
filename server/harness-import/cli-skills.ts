// Skills from the command-line tools on this computer: Claude Code
// (~/.claude/skills), Codex (~/.codex/skills and the shared ~/.agents/skills),
// Gemini CLI (~/.gemini/skills) and Grok CLI (~/.grok/skills). Read-only: the
// source folders are never changed. Atomic keeps one copy of each skill, so
// the same skill found in several tools is offered once; the copies are
// listed unticked as exact copies.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type { FolderCheck } from "./grokbot.ts";
import { fingerprint, readSkillFolder } from "./hermes.ts";
import type { HistorySource } from "./history.ts";
import type { HarnessSource, SourceSkill } from "./model.ts";
import { createSourceReader, type ReaderFs, type SourceReader } from "./source-reader.ts";

export const CLI_SKILLS_KIND = "cli-skills";
export const CLI_SKILLS_LABEL = "Command-line tools";

/** Where each tool keeps its skills, relative to the home folder. Order is
 * precedence: when the same skill name differs between tools, the first wins. */
export const CLI_SKILL_HOMES: ReadonlyArray<{ tool: string; dir: string }> = [
  { tool: "Claude Code", dir: ".claude/skills" },
  { tool: "Codex", dir: ".codex/skills" },
  { tool: "Codex", dir: ".agents/skills" },
  { tool: "Gemini CLI", dir: ".gemini/skills" },
  { tool: "Grok CLI", dir: ".grok/skills" },
];
// ponytail: $CODEX_HOME / $GROK_HOME / $CLAUDE_CONFIG_DIR overrides are not followed; type the folder instead.

const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
const HOME_DIRS = CLI_SKILL_HOMES.map((home) => home.dir.replace(/\./g, "\\.")).join("|");
/** `<skills dir>/<slug>` in a home folder, or `<slug>` in a plain skills folder. */
const SKILL = `(?:(?:${HOME_DIRS})/)?${SLUG}`;

export const CLI_SKILLS_ALLOWLIST = {
  files: [
    new RegExp(`^${SKILL}/SKILL\\.md$`),
    new RegExp(`^${SKILL}/(?:references|scripts)/${SLUG}$`),
  ],
  dirs: [
    /^$/,
    new RegExp(`^(?:${HOME_DIRS})$`),
    new RegExp(`^${SKILL}$`),
    new RegExp(`^${SKILL}/(?:references|scripts)$`),
  ],
};

const isSlug = (name: string) => new RegExp(`^${SLUG}$`).test(name);

/** Skill folders under `base` ("" for the root itself). */
function skillDirs(reader: SourceReader, base: string): string[] {
  const out: string[] = [];
  for (const entry of reader.list(base, "dir")) {
    const dir = base ? `${base}/${entry}` : entry;
    if (isSlug(entry) && reader.exists(`${dir}/SKILL.md`)) out.push(dir);
  }
  return out;
}

/** The tool skill folders present in `root`, or `[""]` when `root` is itself a folder of skills. */
function layout(reader: SourceReader): string[] {
  // The reader's exists() is for files; a tool folder counts when it lists.
  const homes = CLI_SKILL_HOMES.map((home) => home.dir).filter((dir) => reader.list(dir, "dir").length);
  if (homes.length) return homes;
  return skillDirs(reader, "").length ? [""] : [];
}

export function readCliSkills(root: string, fs?: ReaderFs): HarnessSource {
  const reader = createSourceReader(root, CLI_SKILLS_ALLOWLIST, fs);
  const found = new Map<string, { dir: string; print: string }>();
  const skills: SourceSkill[] = [];
  for (const base of layout(reader)) {
    for (const dir of skillDirs(reader, base)) {
      const files = readSkillFolder(reader, dir);
      if (!files) continue;
      const slug = dir.slice(dir.lastIndexOf("/") + 1);
      const print = fingerprint(files);
      const first = found.get(slug);
      // Same name, same content elsewhere: offered as an exact copy by the
      // shared dedupe. Same name, different content: the first tool wins.
      const name = !first ? slug : first.print === print ? `${slug}-copy-${skills.length}` : "";
      if (!name) continue;
      if (!first) found.set(slug, { dir, print });
      skills.push({ slug: name, sourcePath: dir, files });
    }
  }
  return { kind: CLI_SKILLS_KIND, label: CLI_SKILLS_LABEL, root: reader.root, bots: [], routines: [], rooms: [], vendorSkills: [], skills };
}

export function checkCliSkillsFolder(input: unknown): FolderCheck {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, code: "path_required", error: "Choose your home folder, or a folder of skills." };
  }
  if (input.length > 4096 || input.includes("\0")) return { ok: false, code: "not_found", error: "That folder does not exist." };
  let path = input.trim();
  if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
  if (!isAbsolute(path)) return { ok: false, code: "not_absolute", error: "Enter the full path, for example /Users/you." };
  path = resolve(path);
  if (!existsSync(path)) return { ok: false, code: "not_found", error: "That folder does not exist." };
  if (!statSync(path).isDirectory()) return { ok: false, code: "not_folder", error: "That path is a file. Choose a folder instead." };
  try {
    if (layout(createSourceReader(path, CLI_SKILLS_ALLOWLIST)).length) return { ok: true, root: path };
  } catch {
    // Unreadable: reported below.
  }
  return { ok: false, code: "not_skills", error: "No skills here. Choose your home folder (it holds .claude/skills, .codex/skills, .agents/skills, .gemini/skills or .grok/skills) or a folder whose subfolders each have a SKILL.md." };
}

export function detectCliSkills(home = homedir(), fs?: ReaderFs): Array<{ root: string; skills: number }> {
  try {
    const count = readCliSkills(home, fs).skills.length;
    return count ? [{ root: home, skills: count }] : [];
  } catch {
    return [];
  }
}

/** Skills have no conversations. */
export const CLI_SKILLS_HISTORY: HistorySource = {
  project: "",
  receiptPrefix: "cli-skills:",
  available: () => false,
  plan: () => ({ plan: null, unreadable: false }),
  reader: (root, fs) => createSourceReader(root, { files: [], dirs: [] }, fs),
};
