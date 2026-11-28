// Build-paw fill helpers: detect missing / empty / sparse PAW, plan writes from
// interview answers, and commit only after a clear yes — with an extra yes for
// each org/policies file. Also appends me/CHANGELOG.md and refreshes reviewed
// dates. me/personal stays private unless the person asks to put something there.
import { isPolicyPath } from "./loader.ts";
import { PAW_MANIFEST_FILE, serializeManifest, STALE_AFTER_DAYS, type PawManifest } from "./manifest.ts";
import {
  applyLocks, listFiles, pawExists, readManifest, readText, writeText,
} from "./workspace.ts";

export type PawFillState = "missing" | "empty" | "sparse" | "ready";

/** Files that make a first PAW useful (skill acceptance checklist). */
export const COVERAGE_FILES = [
  "me/about-me.md",
  "org/company.md",
  "org/tools.md",
  "org/policies/ai-use.md",
  "org/policies/secrets.md",
] as const;

const PLACEHOLDER_MARKERS = [
  "(fill in)",
  "Your Organization",
  "An Administrator fills this in",
  "## (no updates yet)",
  "Only your Private Bot reads this folder",
];

/** Answers for the build-paw interview (groups A–G). Every field is optional
 * and skippable. Never store secrets or customer PII here. */
export interface BuildPawAnswers {
  name?: string;
  role?: string;
  goals?: string;
  workingStyle?: string;
  neverDo?: string;
  company?: string;
  offer?: string;
  market?: string;
  mission?: string;
  hardRules?: string;
  department?: string;
  teamOwns?: string;
  teamVoice?: string;
  tools?: string;
  toolsApproved?: string;
  toolsForbidden?: string;
  voice?: string;
  preferWords?: string;
  avoidWords?: string;
  positioning?: string;
  aiUse?: string;
  engineeringRules?: string;
  /** True when the person confirmed secrets stay in a password manager. */
  secretsOk?: boolean;
  projects?: string;
  /** Private projects go under me/personal only when allowPersonal is set. */
  privateProjects?: string;
  ownerEmail?: string;
}

export interface WritePlanEntry {
  path: string;
  summary: string;
  policy: boolean;
  body: string;
}

export interface WritePlan {
  entries: WritePlanEntry[];
  changelogLine: string;
}

export interface CommitOptions {
  /** Must be true or nothing is written. */
  confirm: boolean;
  /** Each policy path in the plan must appear here (explicit yes per file). */
  confirmPolicies?: readonly string[];
  /** Required to write anything under me/personal/. */
  allowPersonal?: boolean;
  personEmail?: string;
  now?: Date;
  /** Shown in the changelog date heading, e.g. America/New_York. */
  zoneLabel?: string;
}

export interface CommitResult {
  written: string[];
  rejected: { path: string; reason: string }[];
  changelog: boolean;
}

const clean = (value: string | undefined, max: number) =>
  (value ?? "").replace(/\r\n?/g, "\n").replace(/\u2014/g, ", ").trim().slice(0, max);

/** Looks like a secret the interview must refuse to store. */
export function looksLikeSecret(text: string): boolean {
  return /(?:api[_-]?key|password|secret|token)\s*[:=]\s*\S+/i.test(text)
    || /\bBearer\s+[A-Za-z0-9._\-+/=]{12,}/i.test(text)
    || /\bsk-[A-Za-z0-9]{10,}/.test(text)
    || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text);
}

export function isPlaceholderText(text: string | null | undefined): boolean {
  if (text == null) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_MARKERS.some((marker) => trimmed.includes(marker));
}

function filled(root: string, path: string): boolean {
  return !isPlaceholderText(readText(root, path));
}

/** missing = no paw.yaml; empty = tree with nothing useful filled; sparse =
 * some coverage but not enough for a useful first PAW; ready = covered. */
export function assessPawFill(root: string): PawFillState {
  if (!pawExists(root)) return "missing";
  const aboutFilled = filled(root, "me/about-me.md");
  const companyFilled = filled(root, "org/company.md");
  const covered = COVERAGE_FILES.filter((path) => filled(root, path));
  // A fresh empty template still has policy stubs; without about-me or company
  // it is empty. Some coverage but not a full useful first PAW is sparse.
  if (!aboutFilled && !companyFilled) return "empty";
  if (covered.length < COVERAGE_FILES.length || !aboutFilled) return "sparse";
  return "ready";
}

export function needsBuildPawInterview(root: string): boolean {
  const state = assessPawFill(root);
  return state === "missing" || state === "empty" || state === "sparse";
}

/** Policy or important files whose reviewed date is missing or older than
 * STALE_AFTER_DAYS (90). Used for Phase 3 follow-up questions. */
export function staleOrPlaceholderFiles(root: string, now = Date.now()): string[] {
  if (!pawExists(root)) return [...COVERAGE_FILES];
  const manifest = readManifest(root);
  const out = new Set<string>();
  for (const path of COVERAGE_FILES) {
    if (!filled(root, path)) out.add(path);
  }
  for (const path of listFiles(root)) {
    if (!(path.startsWith("org/") || path.startsWith("departments/")) || !path.endsWith(".md")) continue;
    if (/(^|\/)README\.md$/i.test(path)) continue;
    const reviewed = manifest.files[path]?.reviewed;
    if (!reviewed) {
      out.add(path);
      continue;
    }
    const age = Math.floor((now - Date.parse(`${reviewed}T00:00:00Z`)) / 86_400_000);
    if (Number.isFinite(age) && age >= STALE_AFTER_DAYS) out.add(path);
  }
  return [...out].sort();
}

function departmentId(name: string): string {
  return name.trim().toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

function line(label: string, value: string): string {
  return value ? `- **${label}:** ${value}\n` : "";
}

function bulletList(text: string): string {
  return text
    .split(/\n|;|\u2022/)
    .map((part) => part.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean)
    .map((part) => `- ${part}`)
    .join("\n");
}

/** Build the draft file set from interview answers. Does not write. */
export function planBuildPawWrites(root: string, answers: BuildPawAnswers, options: { now?: Date } = {}): WritePlan {
  const now = options.now ?? new Date();
  const date = now.toISOString().slice(0, 10);
  const entries: WritePlanEntry[] = [];
  const push = (path: string, summary: string, body: string, policy = false) => {
    entries.push({ path, summary, policy, body: body.endsWith("\n") ? body : `${body}\n` });
  };

  const name = clean(answers.name, 80);
  const role = clean(answers.role, 120);
  const goals = clean(answers.goals, 2_000);
  const style = clean(answers.workingStyle, 2_000);
  const neverDo = clean(answers.neverDo, 2_000);
  const company = clean(answers.company, 120);
  const offer = clean(answers.offer, 2_000);
  const market = clean(answers.market, 2_000);
  const mission = clean(answers.mission, 2_000);
  const hardRules = clean(answers.hardRules, 2_000);
  const department = clean(answers.department, 80);
  const teamOwns = clean(answers.teamOwns, 2_000);
  const teamVoice = clean(answers.teamVoice, 2_000);
  const tools = clean(answers.tools, 2_000);
  const toolsApproved = clean(answers.toolsApproved, 2_000);
  const toolsForbidden = clean(answers.toolsForbidden, 2_000);
  const voice = clean(answers.voice, 2_000);
  const preferWords = clean(answers.preferWords, 1_000);
  const avoidWords = clean(answers.avoidWords, 1_000);
  const positioning = clean(answers.positioning, 2_000);
  const aiUse = clean(answers.aiUse, 2_000);
  const engineeringRules = clean(answers.engineeringRules, 2_000);
  const projects = clean(answers.projects, 2_000);
  const privateProjects = clean(answers.privateProjects, 2_000);

  if (name || role || goals || style || neverDo || company || department) {
    push("me/about-me.md", "role, goals and how you like to work", [
      `# About me\n\n`,
      line("Name", name),
      line("Role", role),
      line("Department", department),
      line("Company", company),
      goals ? `\n## Goals\n\n${goals}\n` : "",
      style ? `\n## How I like to work\n\n${style}\n` : "",
      neverDo ? `\n## Never do\n\n${bulletList(neverDo)}\n` : "",
      `\n_From the Atomic PAW interview, ${date}. Edit it any time in Settings > General > PAW._\n`,
    ].join(""));
  }

  if (company || offer || market || mission || hardRules) {
    push("org/company.md", "company name, what you sell, mission and hard rules", [
      `# ${company || "Company"}\n\n`,
      line("Name", company),
      line("What we do", offer),
      line("Who we serve", market),
      line("Mission", mission),
      hardRules ? `\n## Hard rules\n\n${bulletList(hardRules)}\n` : "",
    ].join(""));
  }

  if (department) {
    const id = departmentId(department) || "team";
    push(`departments/${id}/CONTEXT.md`, `team pack for ${department}`, [
      `# ${department}\n\n`,
      teamOwns ? `## What we own\n\n${teamOwns}\n` : "How this team works day to day.\n",
    ].join(""));
    if (teamVoice) {
      push(`departments/${id}/voice.md`, `writing voice for ${department}`, `# ${department} voice\n\n${teamVoice}\n`);
    }
  }

  if (tools || toolsApproved || toolsForbidden) {
    push("org/tools.md", "tools and systems (names only)", [
      `# Tools\n\n`,
      tools ? `## In daily use\n\n${bulletList(tools)}\n\n` : "",
      toolsApproved ? `## Approved for assistants\n\n${bulletList(toolsApproved)}\n\n` : "",
      toolsForbidden ? `## Do not touch\n\n${bulletList(toolsForbidden)}\n` : "",
    ].join(""));
  }

  if (voice || preferWords || avoidWords) {
    push("org/brand/voice.md", "writing voice and brand words", [
      `# Voice\n\n`,
      voice ? `${voice}\n\n` : "",
      preferWords ? `## Prefer\n\n${bulletList(preferWords)}\n\n` : "",
      avoidWords ? `## Avoid\n\n${bulletList(avoidWords)}\n` : "",
    ].join(""));
  }

  if (preferWords || avoidWords) {
    const terms = [
      ...(preferWords ? preferWords.split(/\n|;/).map((w) => w.trim()).filter(Boolean).map((w) => `- Prefer: ${w}`) : []),
      ...(avoidWords ? avoidWords.split(/\n|;/).map((w) => w.trim()).filter(Boolean).map((w) => `- Avoid: ${w}`) : []),
    ].join("\n");
    if (terms) push("org/glossary.md", "glossary terms from brand words", `# Glossary\n\n${terms}\n`);
  }

  if (positioning || market) {
    push("org/marketing/positioning.md", "who you serve and why you are different", [
      `# Positioning\n\n`,
      positioning || market,
      "\n",
    ].join(""));
  }

  if (aiUse || neverDo) {
    push("org/policies/ai-use.md", "what assistants may do alone vs with your OK", [
      `# AI use policy\n\n`,
      aiUse ? `${bulletList(aiUse)}\n` : "- Humans own decisions that affect customers or money.\n- Agents propose; owners approve irreversible actions.\n",
      neverDo ? `\n## Never do\n\n${bulletList(neverDo)}\n` : "",
      "\n- No pasting secrets into prompts or PAW files.\n",
    ].join(""), true);
  }

  if (engineeringRules) {
    push("org/policies/engineering.md", "engineering and code rules", [
      `# Engineering policy\n\n`,
      bulletList(engineeringRules),
      "\n",
    ].join(""), true);
  }

  if (answers.secretsOk || hardRules.toLowerCase().includes("password") || hardRules.toLowerCase().includes("secret")) {
    push("org/policies/secrets.md", "secrets stay in a password manager", `# Secrets policy

- Passwords and API keys live in a password manager, never in PAW, git, or chat.
- If an agent finds a secret in a file, it stops, redacts, and alerts the owner.
- Rotate anything that may have leaked.
`, true);
  }

  if (projects) {
    push("me/projects/active.md", "active projects", `# Active projects\n\n${bulletList(projects)}\n`);
  }

  if (privateProjects) {
    push("me/personal/projects.md", "private projects (me/personal only)", `# Private projects\n\n${bulletList(privateProjects)}\n`);
  }

  // paw.yaml org name / departments / owners when the empty template has no owner yet
  if (pawExists(root) && (company || department || answers.ownerEmail)) {
    const manifest = readManifest(root);
    if (!manifest.owners.org) {
      const next: PawManifest = {
        ...manifest,
        organization: {
          ...manifest.organization,
          name: company || manifest.organization.name,
        },
        owners: {
          ...manifest.owners,
          org: clean(answers.ownerEmail, 120) || manifest.owners.org,
        },
      };
      if (department) {
        const id = departmentId(department) || "team";
        if (!next.departments.some((entry) => entry.id === id)) {
          next.departments = [...next.departments, { id, name: department }];
        }
        if (answers.ownerEmail) {
          next.owners.departments = { ...next.owners.departments, [id]: clean(answers.ownerEmail, 120) };
        }
      }
      push(PAW_MANIFEST_FILE, "organization name and departments in paw.yaml", serializeManifest(next));
    }
  }

  const topics = entries.map((entry) => entry.path.split("/").pop()?.replace(/\.md$/, "") || entry.path).slice(0, 8);
  const changelogLine = topics.length
    ? `Initial PAW filled from interview: ${topics.join(", ")}.`
    : "PAW interview recorded with no file changes.";

  return { entries, changelogLine };
}

/** Append a dated entry at the top of me/CHANGELOG.md (newest first). */
export function appendChangelog(root: string, line: string, options: { now?: Date; zoneLabel?: string } = {}): void {
  const now = options.now ?? new Date();
  const date = now.toISOString().slice(0, 10);
  const heading = options.zoneLabel ? `## ${date} (${options.zoneLabel})` : `## ${date}`;
  const existing = readText(root, "me/CHANGELOG.md");
  const header = "# PAW changelog\n\nDated notes of what changed in this workspace. Newest first.\n\n";
  const body = existing && existing.includes("# PAW changelog")
    ? existing.replace(/^# PAW changelog\n\n(?:Dated notes[^\n]*\n\n)?(?:## \(no updates yet\)\n\n[^\n]*\n\n)?/m, "")
    : existing
      ? `${existing.trim()}\n\n`
      : "";
  writeText(root, "me/CHANGELOG.md", `${header}${heading}\n- ${line.trim()}\n\n${body}`);
}

/** Refresh files.<path>.reviewed in paw.yaml for each written path. */
export function markReviewed(root: string, paths: readonly string[], options: { owner?: string; now?: Date } = {}): void {
  if (!pawExists(root) || !paths.length) return;
  const manifest = readManifest(root);
  const reviewed = (options.now ?? new Date()).toISOString().slice(0, 10);
  const owner = options.owner?.trim() || manifest.owners.org;
  const files = { ...manifest.files };
  for (const path of paths) {
    if (path === PAW_MANIFEST_FILE) continue;
    files[path] = { ...files[path], ...(owner ? { owner } : {}), reviewed };
  }
  writeText(root, PAW_MANIFEST_FILE, serializeManifest({ ...manifest, files }));
}

/**
 * Commit a write plan. Requires confirm: true. Every policy entry must also
 * appear in confirmPolicies. me/personal paths need allowPersonal. Secrets in
 * any body are refused.
 */
export function commitBuildPawWrites(root: string, plan: WritePlan, options: CommitOptions): CommitResult {
  const rejected: CommitResult["rejected"] = [];
  const written: string[] = [];
  if (!options.confirm) {
    return {
      written: [],
      rejected: plan.entries.map((entry) => ({ path: entry.path, reason: "Waiting for a clear yes before saving." })),
      changelog: false,
    };
  }
  const confirmedPolicies = new Set((options.confirmPolicies ?? []).map((path) => path.trim()).filter(Boolean));
  const manifest = pawExists(root) ? readManifest(root) : null;

  for (const entry of plan.entries) {
    if (looksLikeSecret(entry.body)) {
      rejected.push({ path: entry.path, reason: "Refused: looks like a secret. Keep it in a password manager." });
      continue;
    }
    if (entry.path.startsWith("me/personal/") && !options.allowPersonal) {
      rejected.push({ path: entry.path, reason: "me/personal stays private unless you ask to put something there." });
      continue;
    }
    const policy = entry.policy || (manifest ? isPolicyPath(manifest, entry.path) : entry.path.startsWith("org/policies/"));
    if (policy && !confirmedPolicies.has(entry.path)) {
      rejected.push({ path: entry.path, reason: `Policy file needs an explicit yes for ${entry.path}.` });
      continue;
    }
    writeText(root, entry.path, entry.body);
    written.push(entry.path);
  }

  let changelog = false;
  if (written.length) {
    appendChangelog(root, plan.changelogLine, { now: options.now, zoneLabel: options.zoneLabel });
    changelog = true;
    markReviewed(root, written.filter((path) => path !== PAW_MANIFEST_FILE && path !== "me/CHANGELOG.md"), {
      owner: options.personEmail,
      now: options.now,
    });
    if (manifest || pawExists(root)) applyLocks(root, readManifest(root), options.personEmail ?? "");
  }
  return { written, rejected, changelog };
}

/** One-shot: plan then commit. Used by the service and tests. */
export function applyBuildPawInterview(
  root: string,
  answers: BuildPawAnswers,
  options: CommitOptions & { now?: Date } = { confirm: false },
): { plan: WritePlan; result: CommitResult } {
  const plan = planBuildPawWrites(root, answers, { now: options.now });
  const result = commitBuildPawWrites(root, plan, options);
  return { plan, result };
}
