// The PAW folder on disk: ~/workspace/PAW (the home folder's workspace\PAW
// on Windows) with org/, departments/<department>/, me/ and paw.yaml, plus
// ~/repos for code. Atomic creates it itself on first start; the person never
// picks a folder. An existing file is never overwritten here, and nothing
// under ~/workspace/ICM is ever touched (server/icm-context.ts reads it as a
// legacy source).
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import { departmentId, isLockedPath, ownerOf, PAW_MANIFEST_FILE, parseManifest, serializeManifest, type PawManifest } from "./manifest.ts";
import type { PawTemplate } from "./templates.ts";

export function defaultPawRoot(home: string = homedir()): string {
  return join(home, "workspace", "PAW");
}

export function reposRoot(home: string = homedir()): string {
  return join(home, "repos");
}

export function pawExists(root: string): boolean {
  return existsSync(join(root, PAW_MANIFEST_FILE));
}

export function readManifest(root: string): PawManifest {
  try {
    return parseManifest(readFileSync(join(root, PAW_MANIFEST_FILE), "utf8"));
  } catch {
    return parseManifest("");
  }
}

/** Every file in the workspace, as forward-slash relative paths, skipping
 * dot files and folders. */
export function listFiles(root: string, under = ""): string[] {
  const start = under ? join(root, ...under.split("/")) : root;
  if (!existsSync(start)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(root, path).split(sep).join("/"));
    }
  };
  walk(start);
  return out.sort();
}

export function readText(root: string, path: string): string | null {
  try {
    return readFileSync(join(root, ...path.split("/")), "utf8");
  } catch {
    return null;
  }
}

/** Writes a file even when it is locked read-only, then restores the lock. */
export function writeText(root: string, path: string, body: string, options: { locked?: boolean } = {}): void {
  const target = join(root, ...path.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) setWritable(target, true);
  writeFileAtomic(target, body);
  if (options.locked) setWritable(target, false);
}

function setWritable(path: string, writable: boolean): void {
  try {
    const mode = statSync(path).mode & 0o777;
    chmodSync(path, writable ? mode | 0o200 : mode & ~0o222);
  } catch {
    // a file another process just removed: nothing to lock
  }
}

export function isWritable(root: string, path: string): boolean {
  try {
    return (statSync(join(root, ...path.split("/"))).mode & 0o200) !== 0;
  } catch {
    return false;
  }
}

/** The organization and department layers are read-only on disk for staff.
 * Their owner (by the person's email) keeps them writable. On Windows the
 * same call sets or clears the file's read-only attribute. */
export function applyLocks(root: string, manifest: PawManifest, personEmail: string): void {
  const me = personEmail.trim().toLowerCase();
  const manifestFile = existsSync(join(root, PAW_MANIFEST_FILE)) ? [PAW_MANIFEST_FILE] : [];
  for (const path of [...manifestFile, ...listFiles(root, "org"), ...listFiles(root, "departments")]) {
    const owner = ownerOf(manifest, path).toLowerCase();
    setWritable(join(root, ...path.split("/")), !owner || owner === me);
  }
}

export function lockedFor(manifest: PawManifest, path: string, personEmail: string): boolean {
  if (!isLockedPath(path)) return false;
  const owner = ownerOf(manifest, path).toLowerCase();
  return Boolean(owner) && owner !== personEmail.trim().toLowerCase();
}

export interface CreateResult {
  root: string;
  created: boolean;
  /** Files written from the template (existing files are kept). */
  written: string[];
}

/** Create the folders and fill in what is missing from the template. Never
 * replaces a file that is already there. Also makes ~/repos. */
export function ensureWorkspace(root: string, template: PawTemplate, options: { home?: string; personEmail?: string } = {}): CreateResult {
  const created = !pawExists(root);
  for (const folder of ["org", "departments", "me", join("me", "projects"), join("me", "personal")]) {
    mkdirSync(join(root, folder), { recursive: true });
  }
  mkdirSync(reposRoot(options.home), { recursive: true });
  const written: string[] = [];
  const manifest = created ? template.manifest : readManifest(root);
  if (created) {
    writeText(root, PAW_MANIFEST_FILE, serializeManifest(manifest));
    written.push(PAW_MANIFEST_FILE);
  }
  for (const department of manifest.departments) mkdirSync(join(root, "departments", department.id), { recursive: true });
  for (const [path, body] of Object.entries(template.files)) {
    if (existsSync(join(root, ...path.split("/")))) continue;
    writeText(root, path, body);
    written.push(path);
  }
  const personal = join(root, "me", "personal", "README.md");
  if (!existsSync(personal)) {
    writeText(root, "me/personal/README.md", "# Personal\n\nOnly your Private Bot reads this folder. Company bots never see it and it is never synced to your company.\n");
    written.push("me/personal/README.md");
  }
  applyLocks(root, manifest, options.personEmail ?? "");
  return { root, created, written };
}

// ── the setup interview ──────────────────────────────────────────────────

export interface InterviewAnswers {
  name?: string;
  role?: string;
  department?: string;
  company?: string;
  goals?: string;
  workingStyle?: string;
}

const clean = (value: string | undefined, max: number) =>
  (value ?? "").replace(/\r\n?/g, "\n").replace(/—/g, ", ").trim().slice(0, max);

export function aboutMeMarkdown(answers: InterviewAnswers, departmentName: string, now = new Date()): string {
  const line = (label: string, value: string) => (value ? `- **${label}:** ${value}\n` : "");
  const name = clean(answers.name, 80);
  const goals = clean(answers.goals, 2_000);
  const style = clean(answers.workingStyle, 2_000);
  return [
    `# About me\n\n`,
    line("Name", name),
    line("Role", clean(answers.role, 120)),
    line("Department", departmentName),
    line("Company", clean(answers.company, 120)),
    goals ? `\n## Goals\n\n${goals}\n` : "",
    style ? `\n## How I like to work\n\n${style}\n` : "",
    `\n_From the Atomic setup interview, ${now.toISOString().slice(0, 10)}. Edit it any time in Settings > General > PAW._\n`,
  ].join("");
}

/** The department to join: one listed in the manifest (by id or name), or a
 * new one by name when the organization has no owner (the empty template).
 * Null when the answer is blank. */
export function resolveDepartment(manifest: PawManifest, answer: string | undefined): { id: string; name: string; isNew: boolean } | null {
  const raw = clean(answer, 80);
  if (!raw) return null;
  const id = departmentId(raw);
  const listed = manifest.departments.find((department) => department.id === id || department.name.toLowerCase() === raw.toLowerCase());
  if (listed) return { ...listed, isNew: false };
  return id ? { id, name: raw, isNew: true } : null;
}

/** Write me/about-me.md and join the department pack. A department the
 * organization does not list is added only when the organization layer has
 * no owner (the empty template); otherwise the person is not joined to it
 * and the answer is kept in about-me only. */
export function applyInterview(root: string, answers: InterviewAnswers, options: { personEmail?: string; now?: Date; keepAboutMe?: boolean } = {}): { departments: string[]; aboutMe: string } {
  let manifest = readManifest(root);
  const department = resolveDepartment(manifest, answers.department);
  const departments: string[] = [];
  if (department) {
    if (!department.isNew) departments.push(department.id);
    else if (!manifest.owners.org) {
      manifest = { ...manifest, departments: [...manifest.departments, { id: department.id, name: department.name }] };
      writeText(root, PAW_MANIFEST_FILE, serializeManifest(manifest));
      departments.push(department.id);
    }
    if (departments.length && !existsSync(join(root, "departments", department.id, "CONTEXT.md")) && !manifest.owners.org) {
      writeText(root, `departments/${department.id}/CONTEXT.md`, `# ${department.name}\n\nHow this team works: its steps, templates and voice.\n`);
    }
  }
  const aboutMe = aboutMeMarkdown(answers, department?.name ?? "", options.now);
  if (!options.keepAboutMe) writeText(root, "me/about-me.md", aboutMe);
  applyLocks(root, manifest, options.personEmail ?? "");
  return { departments, aboutMe };
}

export function writeAboutMe(root: string, body: string): void {
  writeText(root, "me/about-me.md", body.replace(/\r\n?/g, "\n").slice(0, 24_000));
}

/** Touch-free check used by tests and status: is this file present? */
export function fileExists(root: string, path: string): boolean {
  return existsSync(join(root, ...path.split("/")));
}

/** For callers that need the raw write without lock handling (tests). */
export function writeRaw(root: string, path: string, body: string): void {
  const target = join(root, ...path.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
}
