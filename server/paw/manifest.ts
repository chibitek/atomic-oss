// PAW (Personal AI Workspace) manifest: paw.yaml at the workspace root.
// docs/chibitek/paw.md is the design; docs/chibitek/paw-v1.md documents this
// format. The manifest says who owns each layer, which departments exist,
// which files are company policy (never overridden), what each kind of job
// loads, the token budget, each file's reviewed-on date and where the
// organization and department layers sync from.
//
// Read leniently: a hand-edited file with a bad field falls back to the
// default for that field, never to no PAW at all.
import { parse, stringify } from "yaml";

export const PAW_MANIFEST_FILE = "paw.yaml";
export const DEFAULT_BUDGET_TOKENS = 6_000;
export const MIN_BUDGET_TOKENS = 500;
export const MAX_BUDGET_TOKENS = 60_000;
/** A file not reviewed for this long is flagged by the Primary Bot sweep. */
export const STALE_AFTER_DAYS = 90;
/** Default private repo for the organization layer's version history. */
export const DEFAULT_HISTORY_REPO = "chibitek/paw-chibitek";

export interface PawDepartment {
  id: string;
  name: string;
}

export interface PawLoadRule {
  job: string;
  /** Words or phrases; the rule applies when one appears in the request.
   * The first rule (normally "default") always applies. */
  match: string[];
  /** Globs relative to the PAW root. `{department}` is each department the
   * person joined. */
  files: string[];
}

export interface PawFileMeta {
  owner?: string;
  /** ISO date (YYYY-MM-DD) the owner last reviewed the file. */
  reviewed?: string;
}

export type PawSyncSourceKind = "local" | "nexus";

export interface PawManifest {
  version: 1;
  organization: { name: string; template: string };
  owners: { org: string; departments: Record<string, string> };
  departments: PawDepartment[];
  policies: string[];
  overridable: string[];
  budget: { tokens: number };
  load: PawLoadRule[];
  files: Record<string, PawFileMeta>;
  sync: { source: PawSyncSourceKind; localSource: string; history: { repo: string } };
}

export const DEFAULT_LOAD_RULES: readonly PawLoadRule[] = Object.freeze([
  {
    job: "default",
    match: [],
    files: ["org/company.md", "org/policies/**", "org/brand/brand-rules.md", "departments/{department}/CONTEXT.md", "me/about-me.md"],
  },
]);

export function defaultManifest(organization = "", template = "empty"): PawManifest {
  return {
    version: 1,
    organization: { name: organization, template },
    owners: { org: "", departments: {} },
    departments: [],
    policies: ["org/policies/**"],
    overridable: ["voice.md"],
    budget: { tokens: DEFAULT_BUDGET_TOKENS },
    load: DEFAULT_LOAD_RULES.map((rule) => ({ ...rule, match: [...rule.match], files: [...rule.files] })),
    files: {},
    sync: { source: "nexus", localSource: "", history: { repo: DEFAULT_HISTORY_REPO } },
  };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, max = 400): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const strings = (value: unknown, max = 200): string[] =>
  Array.isArray(value) ? value.map((item) => text(typeof item === "number" ? String(item) : item, max)).filter(Boolean) : [];

/** A department id: lower-case words joined by hyphens. */
export function departmentId(name: string): string {
  return name.trim().toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** A safe relative path inside the workspace: forward slashes, no `..`,
 * not absolute. Globs are allowed (`*`, `**`, `{department}`). */
export function safeRelative(path: string): boolean {
  if (!path || path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\") || path.includes("\0")) return false;
  return !path.split("/").some((part) => part === ".." || part === "");
}

function isoDate(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const raw = text(value, 40);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : undefined;
}

export function normalizeManifest(raw: unknown): PawManifest {
  const value = record(raw);
  const base = defaultManifest();
  const org = record(value.organization);
  const owners = record(value.owners);
  const budget = record(value.budget);
  const sync = record(value.sync);
  const history = record(sync.history);

  const departments: PawDepartment[] = [];
  for (const entry of Array.isArray(value.departments) ? value.departments : []) {
    const item = typeof entry === "string" ? { name: entry } : record(entry);
    const name = text(item.name, 80) || text(item.id, 80);
    const id = departmentId(text(item.id, 80) || name);
    if (id && !departments.some((department) => department.id === id)) departments.push({ id, name: name || id });
  }
  const departmentOwners: Record<string, string> = {};
  for (const [id, owner] of Object.entries(record(owners.departments))) {
    const key = departmentId(id);
    if (key && text(owner)) departmentOwners[key] = text(owner);
  }

  const load: PawLoadRule[] = [];
  for (const entry of Array.isArray(value.load) ? value.load : []) {
    const rule = record(entry);
    const job = text(rule.job, 80);
    const files = strings(rule.files, 300).filter(safeRelative);
    if (!job || !files.length) continue;
    load.push({ job, match: strings(rule.match, 120).map((word) => word.toLowerCase()), files });
  }

  const files: Record<string, PawFileMeta> = {};
  for (const [path, meta] of Object.entries(record(value.files))) {
    if (!safeRelative(path)) continue;
    const entry = record(meta);
    const owner = text(entry.owner);
    const reviewed = isoDate(entry.reviewed);
    files[path] = { ...(owner ? { owner } : {}), ...(reviewed ? { reviewed } : {}) };
  }

  const tokens = Number(budget.tokens);
  const policies = strings(value.policies, 300).filter(safeRelative);
  const overridable = strings(value.overridable, 120).filter((name) => !name.includes("/"));
  return {
    version: 1,
    organization: { name: text(org.name, 120), template: text(org.template, 400) || base.organization.template },
    owners: { org: text(owners.org), departments: departmentOwners },
    departments,
    policies: Array.isArray(value.policies) ? policies : base.policies,
    overridable: Array.isArray(value.overridable) ? overridable : base.overridable,
    budget: {
      tokens: Number.isFinite(tokens) ? Math.min(MAX_BUDGET_TOKENS, Math.max(MIN_BUDGET_TOKENS, Math.round(tokens))) : DEFAULT_BUDGET_TOKENS,
    },
    load: load.length ? load : base.load,
    files,
    sync: {
      // Nexus is the default; only an explicit source: local keeps a folder.
      source: sync.source === "local" ? "local" : "nexus",
      localSource: text(sync.localSource, 4096),
      history: { repo: /^[\w.-]+\/[\w.-]+$/.test(text(history.repo, 200)) ? text(history.repo, 200) : DEFAULT_HISTORY_REPO },
    },
  };
}

export function parseManifest(source: string): PawManifest {
  try {
    return normalizeManifest(parse(source));
  } catch {
    return defaultManifest();
  }
}

export function serializeManifest(manifest: PawManifest): string {
  return `# PAW (Personal AI Workspace) manifest. Format: docs/chibitek/paw-v1.md in the Atomic repo.\n${stringify(manifest, { lineWidth: 0 })}`;
}

// ── globs ────────────────────────────────────────────────────────────────

/** `**` is any depth, `*` anything but a slash. Matched against forward-
 * slash relative paths. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;
    if (char === "*") {
      if (glob[index + 1] === "*") {
        index++;
        if (glob[index + 1] === "/") {
          index++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else {
      out += /[.+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(path);
}

/** Globs with `{department}` expanded once per joined department; a glob
 * that names a department nobody joined is dropped. */
export function expandDepartmentGlobs(globs: readonly string[], departments: readonly string[]): string[] {
  const out: string[] = [];
  for (const glob of globs) {
    if (!glob.includes("{department}")) out.push(glob);
    else for (const department of departments) out.push(glob.replaceAll("{department}", department));
  }
  return [...new Set(out)];
}

// ── owners and freshness ─────────────────────────────────────────────────

/** Who owns a workspace path: the file's own owner, else its layer's. "me"
 * paths belong to the person. "" means nobody (an organization without an
 * owner set, such as the empty template). */
export function ownerOf(manifest: PawManifest, path: string): string {
  const own = manifest.files[path]?.owner;
  if (own) return own;
  if (path.startsWith("org/") || path === PAW_MANIFEST_FILE) return manifest.owners.org;
  const department = /^departments\/([^/]+)\//.exec(path)?.[1];
  if (department) return manifest.owners.departments[department] ?? manifest.owners.org;
  return "";
}

/** The organization and department layers are locked (read-only on disk,
 * edits become change requests) for everyone but the owner. */
export function isLockedPath(path: string): boolean {
  return path.startsWith("org/") || path.startsWith("departments/") || path === PAW_MANIFEST_FILE;
}

export interface StaleFile {
  path: string;
  owner: string;
  reviewed?: string;
  days: number | null;
}

/** Company files (org/ and departments/) that exist on disk and were not
 * reviewed in the last STALE_AFTER_DAYS days, or never. Pure: `present` is
 * the list of files actually in the workspace. */
export function staleFiles(manifest: PawManifest, present: readonly string[], now: number, days = STALE_AFTER_DAYS): StaleFile[] {
  const out: StaleFile[] = [];
  for (const path of [...present].sort()) {
    if (!(path.startsWith("org/") || path.startsWith("departments/")) || !path.endsWith(".md") || /(^|\/)README\.md$/i.test(path)) continue;
    const reviewed = manifest.files[path]?.reviewed;
    const age = reviewed ? Math.floor((now - Date.parse(`${reviewed}T00:00:00Z`)) / 86_400_000) : null;
    if (age !== null && age < days) continue;
    out.push({ path, owner: ownerOf(manifest, path), ...(reviewed ? { reviewed } : {}), days: age });
  }
  return out;
}
