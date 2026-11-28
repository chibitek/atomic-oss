// Thin-pointer CLAUDE.md / AGENTS.md generation for raw CLI harnesses that
// read a startup config file outside Atomic (Claude Code, Codex). One brain
// (the PAW folder), one doorway file per tool. Reuses the pointer format and
// backup-first policy from the paw-workspace-builder skill's wiring.md, so
// there is one generation path rather than a second one invented here.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import type { PawManifest } from "./manifest.ts";
import { readText } from "./workspace.ts";

export interface CliTool {
  id: "claude-code" | "codex";
  name: string;
  /** Relative to home; joined per-OS. */
  dir: string;
  file: string;
}

// Only the two CLI harnesses this ticket covers. Gemini CLI, Hermes and
// OpenClaw use the same table shape in wiring.md but are out of scope here.
export const CLI_TOOLS: readonly CliTool[] = Object.freeze([
  { id: "claude-code", name: "Claude Code", dir: ".claude", file: "CLAUDE.md" },
  { id: "codex", name: "Codex", dir: ".codex", file: "AGENTS.md" },
]);

export function pointerPath(tool: CliTool, home: string): string {
  return join(home, tool.dir, tool.file);
}

const NAME_RE = /^- \*\*Name:\*\* (.+)$/m;
const ROLE_RE = /^- \*\*Role:\*\* (.+)$/m;

/** Up to `max` bullet lines quoted from the locked brand/policy file. The
 * pointer never invents rules, it surfaces the org layer's own words. */
function nonNegotiables(root: string, max = 5): string[] {
  const text = readText(root, "org/brand/brand-rules.md") ?? "";
  return text
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .slice(0, max);
}

/** The thin pointer file's content for one CLI tool, built from a real
 * paw.yaml and me/about-me.md — nothing here is guessed. */
export function renderPointer(tool: CliTool, root: string, manifest: PawManifest, options: { projectsPath?: string } = {}): string {
  const aboutMe = readText(root, "me/about-me.md") ?? "";
  const name = aboutMe.match(NAME_RE)?.[1]?.trim();
  const role = aboutMe.match(ROLE_RE)?.[1]?.trim();
  const org = manifest.organization.name || "the organization";
  const heading = tool.file.replace(/\.md$/, "");
  const who = name ? `${heading}.md — ${name} (pointer)` : `${heading}.md — ${org} (pointer)`;
  const identity = name ? `I'm ${name}${role ? `, ${role}` : ""}.` : `This is ${org}'s PAW setup.`;
  const orgLine = org !== "the organization" ? ` Part of ${org}.` : "";
  const departmentLine = manifest.departments.length
    ? "\n- `~/workspace/PAW/departments/<department>/CONTEXT.md` — how my team works"
    : "";
  const projectsPath = options.projectsPath ?? "~/repos";
  const rules = nonNegotiables(root);
  const ruleLines = rules.length ? rules.map((rule) => `- ${rule}`).join("\n") + "\n" : "";

  return `# ${who}

${identity}${orgLine}

## Source of truth — read this first
My full context lives in the PAW workspace. Read before non-trivial work:
- \`~/workspace/PAW/org/company.md\` — who we are, the rules that always apply
- \`~/workspace/PAW/me/about-me.md\` — who I am, my goals and working style${departmentLine}

In a project under ${projectsPath}, that project's local config wins for local detail.

## Non-negotiables (safety net — full set in PAW)
${ruleLines}- Be direct and concise; verify before done; ask when ambiguous.
`;
}

export interface WritePointerResult {
  path: string;
  backedUp: boolean;
}

/** Writes the pointer file, backing up anything already there to a single
 * flat `<file>.bak` first (overwritten each time, never a versioned chain). */
export function writeCliPointer(home: string, tool: CliTool, content: string): WritePointerResult {
  const path = pointerPath(tool, home);
  let backedUp = false;
  if (existsSync(path)) {
    copyFileSync(path, `${path}.bak`);
    backedUp = true;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, content);
  return { path, backedUp };
}
