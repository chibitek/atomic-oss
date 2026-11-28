// Hermes adapter: every Hermes profile becomes one bot. The default profile
// is the Hermes home itself (~/.hermes); every folder under profiles/ is
// another. It reads only the allowlisted files below. It never opens
// auth.json, mcp-tokens/, pairing/, logs, sessions/ or any database; the
// .env file is read for the NAMES of channel credentials, never their values.
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

import { hermesMcpServers, mcpTargetKey } from "../mcp-import-detect.ts";
import type { FolderCheck } from "./grokbot.ts";
import type { HarnessSource, SourceBot, SourceMcpServer, SourceMemoryFile, SourceRoutine, SourceSkill, SourceSkillFile, SourceTrigger } from "./model.ts";
import { DEFAULT_RULES, type ImportRules } from "./rules.ts";
import { createSourceReader, MAX_MEMORY_FILE_BYTES, type ReaderFs, type SourceReader } from "./source-reader.ts";

const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
const PROFILE = `(?:profiles/${SLUG}/)?`;
const SKILL_DIR = `${PROFILE}skills/${SLUG}(?:/${SLUG})?`;

/** Everything the Hermes adapter may open. Anything else is refused. */
export const HERMES_ALLOWLIST = {
  files: [
    new RegExp(`^${PROFILE}${SLUG}\\.md$`),
    new RegExp(`^${PROFILE}(?:config|profile)\\.yaml$`),
    new RegExp(`^${PROFILE}\\.env$`),
    new RegExp(`^${PROFILE}memories/(?:MEMORY|USER)\\.md$`),
    new RegExp(`^${PROFILE}cron/jobs\\.json$`),
    new RegExp(`^${PROFILE}skills/\\.bundled_manifest$`),
    new RegExp(`^${SKILL_DIR}/SKILL\\.md$`),
    new RegExp(`^${SKILL_DIR}/(?:references|scripts)/${SLUG}$`),
  ],
  dirs: [
    /^$/,
    /^profiles$/,
    new RegExp(`^profiles/${SLUG}$`),
    new RegExp(`^${PROFILE}skills$`),
    new RegExp(`^${SKILL_DIR}$`),
    new RegExp(`^${SKILL_DIR}/(?:references|scripts)$`),
  ],
};

/** The profile id of the Hermes home itself. */
export const DEFAULT_PROFILE_ID = "default";
/** Mirrors HERMES_CONFIG_MODEL_ID in server/drivers/acp/hermes.ts: Hermes
 * runs on the model its own config.yaml names. */
export const HERMES_CONFIG_MODEL = "hermes-default";
/** Instructions beyond this stay out of the bot's standing instructions and
 * land in memory topic files instead: the persona is rendered twice at most
 * and must fit Atomic's 24,000-byte limit. */
export const HERMES_PERSONA_MAX_BYTES = 10_000;
const MAX_SKILL_EXTRA_FILES = 25;
const MAX_SKILL_EXTRA_BYTES = 1024 * 1024;
const TEXT_EXTENSION = /\.(?:md|markdown|txt|py|sh|bash|zsh|js|mjs|cjs|ts|json|ya?ml|toml|rb|sql|html|css|csv)$/i;

/** Session sources a person typed into; cron and subagent runs are not conversations. */
export const HERMES_PERSON_CHANNELS = ["cli", "tui", "desktop", "telegram", "api_server"] as const;

const PLATFORM_LABELS: Record<string, string> = {
  api_server: "API server",
  slack: "Slack",
  discord: "Discord",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  mattermost: "Mattermost",
  matrix: "Matrix",
  signal: "Signal",
  email: "Email",
  buzz: "Buzz",
  sms: "SMS",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (value: string, max: number) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

export function hermesRules(): ImportRules {
  return {
    ...DEFAULT_RULES,
    orchestratorName: "chief-of-staff",
    dropEmptyBotsNamed: [],
    personalSkills: [],
    nearDuplicatePairs: [],
    toolRewrites: {},
    boxPathPattern: /(?!)/,
  };
}

/** Where Hermes itself looks when HERMES_HOME is not set. */
export const defaultHermesHome = (env: NodeJS.ProcessEnv = process.env) => resolve(env.HERMES_HOME || join(homedir(), ".hermes"));

const isHermesHome = (path: string) =>
  ["config.yaml", "SOUL.md", "profiles"].some((name) => existsSync(join(path, name)));

export function checkHermesFolder(input: unknown): FolderCheck {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, code: "path_required", error: "Choose your Hermes folder (usually ~/.hermes)." };
  }
  if (input.length > 4096 || input.includes("\0")) return { ok: false, code: "not_found", error: "That folder does not exist." };
  let path = input.trim();
  if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
  if (!isAbsolute(path)) return { ok: false, code: "not_absolute", error: "Enter the full path to your Hermes folder, for example /Users/you/.hermes." };
  path = resolve(path);
  if (!existsSync(path)) return { ok: false, code: "not_found", error: "That folder does not exist." };
  if (!statSync(path).isDirectory()) return { ok: false, code: "not_folder", error: "That path is a file. Choose the Hermes folder instead." };
  if (isHermesHome(path)) return { ok: true, root: path };
  return { ok: false, code: "not_hermes", error: "This folder is not a Hermes home. Choose the folder that contains config.yaml or profiles (usually ~/.hermes)." };
}

interface Profile {
  id: string;
  /** "" for the Hermes home, else `profiles/<name>/`. */
  base: string;
  name: string;
}

function profilesOf(reader: SourceReader): Profile[] {
  const out: Profile[] = [];
  const home = reader.root;
  if (["config.yaml", "SOUL.md"].some((file) => reader.exists(file))) {
    // A single profile folder picked on its own keeps its profile name.
    const name = basename(dirname(home)) === "profiles" ? basename(home) : "Hermes";
    out.push({ id: DEFAULT_PROFILE_ID, base: "", name });
  }
  for (const name of reader.list("profiles", "dir")) {
    if (!new RegExp(`^${SLUG}$`).test(name) || name === DEFAULT_PROFILE_ID) continue;
    const base = `profiles/${name}/`;
    if (["config.yaml", "SOUL.md"].some((file) => reader.exists(`${base}${file}`))) out.push({ id: name, base, name });
  }
  return out;
}

/** Hermes homes on this computer, for the import's source list. */
export function detectHermes(env: NodeJS.ProcessEnv = process.env, fs?: ReaderFs): Array<{ root: string; profiles: number }> {
  const home = defaultHermesHome(env);
  if (!existsSync(home) || !statSync(home).isDirectory() || !isHermesHome(home)) return [];
  try {
    return [{ root: home, profiles: profilesOf(createSourceReader(home, HERMES_ALLOWLIST, fs)).length }];
  } catch {
    return [];
  }
}

function readYaml(reader: SourceReader, path: string): Record<string, unknown> {
  try {
    const value: unknown = parseYaml(reader.readText(path) ?? "");
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** Hermes memory files keep one entry per block, blocks split by a line holding only §. */
export function splitHermesMemory(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split(/^[ \t]*§[ \t]*$/m).map((entry) => entry.trim()).filter(Boolean);
}

function readMemory(reader: SourceReader, profile: Profile): SourceMemoryFile[] {
  const sections: string[] = [];
  const paths: string[] = [];
  for (const [file, heading] of [["MEMORY.md", "Notes"], ["USER.md", "About the person"]] as const) {
    const path = `${profile.base}memories/${file}`;
    const text = reader.readText(path, { maxBytes: MAX_MEMORY_FILE_BYTES });
    const entries = text ? splitHermesMemory(text) : [];
    if (!entries.length) continue;
    sections.push(`## ${heading}\n\n${entries.join("\n\n")}`);
    paths.push(path);
  }
  return sections.length ? [{ file: "profile.md", sourcePath: paths.join(", "), content: `${sections.join("\n\n")}\n` }] : [];
}

/** The profile's instructions: its description, SOUL.md, AGENTS.md, the other
 * top-level notes beside them, and the personality its config selects. What
 * does not fit the persona budget becomes a memory topic file. */
function readInstructions(reader: SourceReader, profile: Profile, config: Record<string, unknown>, description: string) {
  const names = reader.list(profile.base.replace(/\/$/, ""), "file")
    .filter((name) => new RegExp(`^${SLUG}\\.md$`).test(name) && !/^(?:memory|user)\.md$/i.test(name));
  const ordered = [
    ...["SOUL.md", "AGENTS.md"].filter((name) => names.includes(name)),
    ...names.filter((name) => name !== "SOUL.md" && name !== "AGENTS.md"),
  ];
  const parts: Array<{ file: string; text: string }> = [];
  if (description) parts.push({ file: "profile.yaml", text: description });
  for (const file of ordered) {
    const text = reader.readText(`${profile.base}${file}`)?.trim();
    if (text) parts.push({ file, text });
  }
  const display = isRecord(config.display) ? config.display : {};
  const personalities = isRecord(config.agent) && isRecord(config.agent.personalities) ? config.agent.personalities : {};
  const chosen = str(display.personality).trim();
  const style = chosen ? personalities[chosen] : undefined;
  const styleText = typeof style === "string" ? style : isRecord(style) ? str(style.system_prompt) || str(style.prompt) : "";
  if (styleText.trim()) parts.push({ file: `personality ${chosen}`, text: `Personality (${chosen}): ${styleText.trim()}` });

  const kept: string[] = [];
  const overflow: SourceMemoryFile[] = [];
  let bytes = 0;
  for (const part of parts) {
    const size = Buffer.byteLength(part.text, "utf8") + 2;
    if (bytes + size <= HERMES_PERSONA_MAX_BYTES || !kept.length) {
      kept.push(part.text);
      bytes += size;
      continue;
    }
    const slug = part.file.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "notes";
    overflow.push({ file: `instructions-${slug}.md`, sourcePath: `${profile.base}${part.file}`, content: `# ${part.file}\n\n${part.text}\n` });
  }
  let persona = kept.join("\n\n");
  if (Buffer.byteLength(persona, "utf8") > HERMES_PERSONA_MAX_BYTES) {
    overflow.unshift({ file: "instructions-full.md", sourcePath: `${profile.base}${ordered[0] ?? "profile.yaml"}`, content: `${persona}\n` });
    persona = Buffer.from(persona, "utf8").subarray(0, HERMES_PERSONA_MAX_BYTES).toString("utf8").replace(/�+$/, "");
  }
  return { persona, overflow };
}

/** Names of the channel credentials in a profile's .env. Values are never kept. */
export function envKeyNames(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match) names.add(match[1]!);
  }
  return [...names].sort();
}

function channelNotes(reader: SourceReader, profile: Profile, config: Record<string, unknown>): string[] {
  let envNames: string[] = [];
  try {
    const text = reader.readText(`${profile.base}.env`);
    envNames = text ? envKeyNames(text) : [];
  } catch {
    envNames = [];
  }
  const platforms = isRecord(config.platforms) ? config.platforms : {};
  const out: string[] = [];
  for (const [platform, label] of Object.entries(PLATFORM_LABELS)) {
    const prefix = `${platform.toUpperCase()}_`;
    const keys = envNames.filter((name) => name.startsWith(prefix));
    const entry = platforms[platform];
    const enabled = isRecord(entry) && entry.enabled === true;
    const credential = keys.some((name) => /(?:TOKEN|KEY|SECRET|PASSWORD|WEBHOOK)/.test(name));
    if (!enabled && !credential) continue;
    out.push(`Reconnect ${label} in Atomic: it was connected in Hermes${keys.length ? ` (${keys.join(", ")})` : ""}. No credential was copied.`);
  }
  return out;
}

function approvalNotes(config: Record<string, unknown>): string[] {
  const out: string[] = [];
  const approvals = isRecord(config.approvals) ? config.approvals : {};
  const mode = str(approvals.mode).trim();
  if (mode && mode !== "manual") {
    out.push(`Hermes approvals were "${oneLine(mode, 30)}", which has no exact Atomic match; the bot starts on Ask. Choose its approval level in its settings.`);
  }
  const allow = Array.isArray(config.command_allowlist) ? config.command_allowlist.filter((item): item is string => typeof item === "string") : [];
  if (allow.length) {
    const shown = allow.slice(0, 3).map((item) => `"${oneLine(item, 60)}"`).join(", ");
    out.push(`Hermes always allowed ${allow.length} command pattern${allow.length === 1 ? "" : "s"} (${shown}${allow.length > 3 ? ", and more" : ""}); Atomic does not carry them over. Allow them from an approval card when they come up.`);
  }
  return out;
}

function memoryNote(config: Record<string, unknown>): string[] {
  const memory = isRecord(config.memory) ? config.memory : {};
  const provider = str(memory.provider).trim();
  if (!provider || /^(?:builtin|built-in|local|file|files|none|default)$/i.test(provider)) return [];
  return [`Hermes kept this bot's long-term memory in the "${oneLine(provider, 40)}" memory provider; only memories/MEMORY.md and USER.md were imported.`];
}

function engineOf(reader: SourceReader, profile: Profile): SourceBot["engine"] {
  const home = resolve(reader.root, profile.base || ".");
  const isDefault = home === defaultHermesHome();
  const slug = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "profile";
  return {
    driverKind: "hermesAgent",
    label: profile.id === DEFAULT_PROFILE_ID ? "Hermes (default profile)" : `Hermes (${profile.name} profile)`,
    environment: isDefault ? {} : { HERMES_HOME: home },
    identity: ["HERMES_HOME"],
    instanceIdBase: `hermes-${slug}`,
    model: HERMES_CONFIG_MODEL,
  };
}

function trigger(schedule: unknown, timeZone: string | undefined, nextRun: unknown): SourceTrigger {
  const raw = isRecord(schedule) ? schedule : {};
  const kind = str(raw.kind);
  if (kind === "cron" && str(raw.expr).trim()) {
    return { type: "cron", expression: str(raw.expr).trim().replace(/\s+/g, " "), ...(timeZone ? { timeZone } : {}) };
  }
  if (kind === "interval" && typeof raw.minutes === "number") {
    const anchorAt = Date.parse(str(nextRun));
    return { type: "interval", minutes: raw.minutes, ...(Number.isFinite(anchorAt) ? { anchorAt } : {}) };
  }
  return { type: "unknown", kind: kind || "none" };
}

function readRoutines(reader: SourceReader, profile: Profile, config: Record<string, unknown>): SourceRoutine[] {
  const path = `${profile.base}cron/jobs.json`;
  let data: unknown;
  try {
    data = JSON.parse(reader.readText(path) ?? "null");
  } catch {
    return [];
  }
  const jobs = isRecord(data) && Array.isArray(data.jobs) ? data.jobs.filter(isRecord) : [];
  const timeZone = str(config.timezone).trim() || undefined;
  return jobs.map((job, index) => {
    const id = str(job.id).trim() || `job-${index + 1}`;
    const slug = id.replace(/[^A-Za-z0-9._-]+/g, "-");
    const skills = [...new Set([...(Array.isArray(job.skills) ? job.skills : []), job.skill].filter((item): item is string => typeof item === "string" && Boolean(item.trim())))];
    const model = typeof job.model === "string" ? job.model : isRecord(job.model) ? str(job.model.model) || str(job.model.name) : "";
    const deliver = str(job.deliver).trim();
    const platform = deliver.split(":")[0]!.trim().toLowerCase();
    const flags: string[] = [];
    let delivery: string | undefined;
    if (platform === "slack") delivery = `Slack${deliver.includes(":") ? ` ${deliver.slice(deliver.indexOf(":") + 1).trim()}` : ""}`;
    else if (platform && !["local", "origin", "none"].includes(platform)) flags.push(`delivery-not-carried:${platform.replace(/[^a-z0-9_-]/g, "")}`);
    return {
      sourcePath: `${path}#${slug}`,
      slug,
      botSourceId: profile.id,
      name: str(job.name).trim() || slug,
      prompt: str(job.prompt).trim(),
      trigger: trigger(job.schedule, timeZone, job.next_run_at),
      enabled: job.enabled !== false && str(job.state) !== "paused",
      provenance: "user" as const,
      ...(delivery ? { delivery } : {}),
      ...(skills.length ? { skills } : {}),
      ...(model.trim() ? { modelHint: oneLine(model, 60) } : {}),
      ...(flags.length ? { flags } : {}),
    };
  });
}

/** SKILL.md plus the text files under references/ and scripts/. Shared with the CLI skills adapter. */
export function readSkillFolder(reader: SourceReader, dir: string): SourceSkillFile[] | null {
  const main = reader.readText(`${dir}/SKILL.md`);
  if (main === null) return null;
  const files: SourceSkillFile[] = [{ file: "SKILL.md", sourcePath: `${dir}/SKILL.md`, content: main }];
  let bytes = 0;
  for (const folder of ["references", "scripts"]) {
    for (const name of reader.list(`${dir}/${folder}`, "file")) {
      if (files.length > MAX_SKILL_EXTRA_FILES || !new RegExp(`^${SLUG}$`).test(name) || !TEXT_EXTENSION.test(name)) continue;
      let content: string | null;
      try {
        content = reader.readText(`${dir}/${folder}/${name}`);
      } catch {
        continue;
      }
      if (!content?.trim() || bytes + content.length > MAX_SKILL_EXTRA_BYTES) continue;
      bytes += content.length;
      files.push({ file: `${folder}/${name}`, sourcePath: `${dir}/${folder}/${name}`, content });
    }
  }
  return files;
}

/** skills/<skill>/SKILL.md and skills/<category>/<skill>/SKILL.md. */
function skillFolders(reader: SourceReader, profile: Profile): Array<{ slug: string; dir: string }> {
  const root = `${profile.base}skills`;
  const out: Array<{ slug: string; dir: string }> = [];
  for (const entry of reader.list(root, "dir")) {
    if (!new RegExp(`^${SLUG}$`).test(entry)) continue;
    if (reader.exists(`${root}/${entry}/SKILL.md`)) {
      out.push({ slug: entry, dir: `${root}/${entry}` });
      continue;
    }
    for (const skill of reader.list(`${root}/${entry}`, "dir")) {
      if (new RegExp(`^${SLUG}$`).test(skill) && reader.exists(`${root}/${entry}/${skill}/SKILL.md`)) out.push({ slug: skill, dir: `${root}/${entry}/${skill}` });
    }
  }
  return out;
}

function bundledSkills(reader: SourceReader, profile: Profile): Set<string> {
  const text = reader.readText(`${profile.base}skills/.bundled_manifest`) ?? "";
  return new Set(text.split(/\r?\n/).map((line) => line.split(":")[0]!.trim()).filter(Boolean));
}

export const fingerprint = (files: SourceSkillFile[]) =>
  createHash("sha256").update(files.map((file) => `${file.file}\0${file.content.replace(/\r\n/g, "\n").trim()}`).join("\0\0")).digest("hex");

/** One skill per slug and content across profiles. The version most profiles
 * share keeps the slug; a profile's own edit becomes `<slug>-<profile>`. */
function mergeSkills(found: Array<{ profile: Profile; slug: string; files: SourceSkillFile[] }>): SourceSkill[] {
  const bySlug = new Map<string, Array<{ profile: Profile; files: SourceSkillFile[]; print: string }>>();
  for (const item of found) bySlug.set(item.slug, [...(bySlug.get(item.slug) ?? []), { profile: item.profile, files: item.files, print: fingerprint(item.files) }]);
  const out: SourceSkill[] = [];
  const taken = new Set(bySlug.keys());
  for (const [slug, copies] of [...bySlug].sort(([a], [b]) => a.localeCompare(b))) {
    const variants = new Map<string, typeof copies>();
    for (const copy of copies) variants.set(copy.print, [...(variants.get(copy.print) ?? []), copy]);
    const ranked = [...variants.values()].sort((a, b) => b.length - a.length);
    ranked.forEach((variant, index) => {
      let name = slug;
      if (index) {
        const base = `${slug}-${variant[0]!.profile.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`.slice(0, 64).replace(/-+$/, "");
        name = base;
        for (let n = 2; taken.has(name); n++) name = `${base.slice(0, 60)}-${n}`;
        taken.add(name);
      }
      out.push({
        slug: name,
        sourcePath: variant[0]!.files[0]!.sourcePath,
        files: variant[0]!.files,
        ownerSourceIds: variant.map((copy) => copy.profile.id),
      });
    });
  }
  return out;
}

function readMcpServers(profiles: Array<{ profile: Profile; config: Record<string, unknown> }>): SourceMcpServer[] {
  const byKey = new Map<string, SourceMcpServer>();
  const names = new Map<string, string>();
  for (const { profile, config } of profiles) {
    for (const found of hermesMcpServers(config)) {
      const target = mcpTargetKey(found.spec);
      const key = `${found.name}\0${target}`;
      const known = byKey.get(key);
      if (known) {
        if (!known.botSourceIds.includes(profile.id)) known.botSourceIds.push(profile.id);
        continue;
      }
      const clash = names.get(found.name);
      const name = clash !== undefined && clash !== target ? `${found.name} (${profile.name})` : found.name;
      names.set(found.name, clash ?? target);
      byKey.set(key, {
        name,
        sourcePath: `${profile.base}config.yaml`,
        spec: found.spec,
        enabledInSource: !found.notes.some((note) => note.code === "disabledInSource"),
        botSourceIds: [profile.id],
      });
    }
  }
  return [...byKey.values()];
}

export interface ReadHermesOptions {
  rules?: ImportRules;
  /** Also read Hermes' bundled skills (the in-app import offers them unticked). */
  vendorSkillFiles?: boolean;
  fs?: ReaderFs;
}

export function readHermesHome(root: string, options: ReadHermesOptions = {}): HarnessSource {
  const reader = createSourceReader(root, HERMES_ALLOWLIST, options.fs);
  const profiles = profilesOf(reader);
  const bots: SourceBot[] = [];
  const routines: SourceRoutine[] = [];
  const skillsFound: Array<{ profile: Profile; slug: string; files: SourceSkillFile[] }> = [];
  const vendorFound: typeof skillsFound = [];
  const vendorNames = new Set<string>();
  const configs: Array<{ profile: Profile; config: Record<string, unknown> }> = [];
  let orchestrator: string | undefined;

  for (const profile of profiles) {
    const config = readYaml(reader, `${profile.base}config.yaml`);
    const meta = readYaml(reader, `${profile.base}profile.yaml`);
    configs.push({ profile, config });
    const description = str(meta.description).trim();
    const firstSentence = description.split(/(?<=[.!?])\s+/)[0] ?? "";
    const title = oneLine(description.length <= 200 ? description : firstSentence, 200);
    const { persona, overflow } = readInstructions(reader, profile, config, description.length > title.length ? description : "");
    const notes = [
      ...channelNotes(reader, profile, config),
      ...approvalNotes(config),
      ...memoryNote(config),
      ...(overflow.length ? [`Some instructions were too long for the bot's standing instructions and are in its memory: ${overflow.map((file) => `memory/${file.file}`).join(", ")}.`] : []),
    ];
    bots.push({
      sourceId: profile.id,
      sourcePath: profile.base || ".",
      name: profile.name,
      title,
      persona,
      memory: [...readMemory(reader, profile), ...overflow],
      engine: engineOf(reader, profile),
      ...(notes.length ? { notes } : {}),
    });
    const role = `${str(meta.role)} ${meta.chief_of_staff === true ? "chief of staff" : ""}`;
    if (!orchestrator && (/chief[-_ ]?of[-_ ]?staff/i.test(profile.name) || /chief[-_ ]?of[-_ ]?staff/i.test(role))) orchestrator = profile.id;
    routines.push(...readRoutines(reader, profile, config));

    const bundled = bundledSkills(reader, profile);
    for (const { slug, dir } of skillFolders(reader, profile)) {
      if (bundled.has(slug)) {
        vendorNames.add(slug);
        if (!options.vendorSkillFiles) continue;
      }
      let files: SourceSkillFile[] | null;
      try {
        files = readSkillFolder(reader, dir);
      } catch {
        continue;
      }
      if (files) (bundled.has(slug) ? vendorFound : skillsFound).push({ profile, slug, files });
    }
  }

  return {
    kind: "hermes",
    label: "Hermes",
    root: reader.root,
    bots,
    routines,
    skills: mergeSkills(skillsFound),
    rooms: [],
    vendorSkills: [...vendorNames].sort(),
    ...(options.vendorSkillFiles ? { vendorSkillFiles: mergeSkills(vendorFound) } : {}),
    ...(orchestrator ? { orchestratorSourceId: orchestrator } : {}),
    mcpServers: readMcpServers(configs),
  };
}
