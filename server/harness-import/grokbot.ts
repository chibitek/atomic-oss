// Grok Bot fleet backup adapter: parses the allowlisted files into the
// neutral harness model. It never lists an agent folder, so it never learns
// the names of the stores that sit beside profile.json. It lists only the
// memory/ folder, whose markdown notes are the bot's own memory.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

import type { HarnessSource, SourceBot, SourceMemoryFile, SourceRoom, SourceRoutine, SourceSkill, SourceTrigger } from "./model.ts";
import { DEFAULT_RULES, type ImportRules } from "./rules.ts";
import { createSourceReader, MAX_MEMORY_FILE_BYTES, type ReaderFs, type SourceReader } from "./source-reader.ts";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
const MONTH = "\\d{4}-\\d{2}";

/** Everything the Grok adapter may open. Anything else is refused. */
export const GROKBOT_ALLOWLIST = {
  files: [
    new RegExp(`^agent-data/agents/active-agent\\.json$`),
    new RegExp(`^agent-data/agents/main-agent\\.json$`),
    new RegExp(`^agent-data/agents/${UUID}/profile\\.json$`),
    new RegExp(`^agent-data/agents/${UUID}/group\\.json$`),
    new RegExp(`^agent-data/agents/${UUID}/automations/${SLUG}/automation\\.json$`),
    new RegExp(`^agent-data/agents/${UUID}/memory/${SLUG}\\.md$`),
    new RegExp(`^agent-data/agents/${UUID}/memory/log/${MONTH}\\.md$`),
    new RegExp(`^agent-data/workflows/${SLUG}/${SLUG}\\.md$`),
    new RegExp(`^agent-data/managed-skills/skills/${SLUG}/SKILL\\.md$`),
    /^scheduled-comms-handoff\/inventory\.json$/,
  ],
  dirs: [
    /^agent-data\/agents$/,
    new RegExp(`^agent-data/agents/${UUID}/automations$`),
    new RegExp(`^agent-data/agents/${UUID}/memory$`),
    new RegExp(`^agent-data/agents/${UUID}/memory/log$`),
    /^agent-data\/workflows$/,
    new RegExp(`^agent-data/workflows/${SLUG}$`),
    /^agent-data\/managed-skills\/skills$/,
    new RegExp(`^agent-data/managed-skills/skills/${SLUG}$`),
  ],
};

/** What the opt-in conversation history step may open, and nothing else:
 * each bot's transcript store (and its write-ahead log, to tell whether the
 * store is fully checkpointed) and the content-addressed files its messages
 * point at. Only history.ts uses it; readGrokBackup never does, so a normal
 * import still never opens a conversation store. */
export const GROKBOT_HISTORY_ALLOWLIST = {
  files: [
    new RegExp(`^agent-data/agents/${UUID}/store\\.db(?:-wal)?$`),
    new RegExp(`^agent-data/agents/${UUID}/attachments/[0-9a-f]{64}\\.[A-Za-z0-9]{1,16}$`),
    new RegExp(`^agent-data/agents/${UUID}/assets/[0-9a-f]{64}\\.(?:png|jpe?g|gif|webp)$`),
  ],
  dirs: [],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

function readJson(reader: SourceReader, path: string): Record<string, unknown> | null {
  const raw = reader.readText(path);
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : null;
  } catch {
    throw new Error(`Invalid JSON in backup file: ${path}`);
  }
}

/** Grok cron strings sometimes carry a CRON_TZ= prefix. */
export function parseGrokCron(schedule: string): { expression: string; timeZone?: string } {
  const match = /^\s*CRON_TZ=(\S+)\s+(.+)$/.exec(schedule);
  if (match) return { expression: match[2]!.trim().replace(/\s+/g, " "), timeZone: match[1] };
  return { expression: schedule.trim().replace(/\s+/g, " ") };
}

function trigger(automation: Record<string, unknown>): SourceTrigger {
  if (typeof automation.schedule === "string" && automation.schedule.trim()) {
    return { type: "cron", ...parseGrokCron(automation.schedule) };
  }
  const raw = isRecord(automation.trigger) ? automation.trigger : null;
  if (raw?.type === "slack") {
    return {
      type: "slack",
      channel: str(raw.channel) || "*",
      match: isRecord(raw.match) ? str(raw.match.kind) || "message" : "message",
    };
  }
  return { type: "unknown", kind: str(raw?.type) || "none" };
}

export const RECURRING_JOBS_MEMORY = "grokbot-recurring-jobs.md";

interface HandoffInventory {
  /** "<owner uuid>/<automation slug>" -> where that job delivered. */
  delivery: Map<string, string>;
  /** Jobs with no automation, by owner uuid ("" when the owner is unknown). */
  recurring: Map<string, Record<string, unknown>[]>;
}

function recurringJobsNote(jobs: Record<string, unknown>[]): string {
  const sections = jobs.map((job) => {
    const line = (label: string, key: string) => (str(job[key]).trim() ? `- ${label}: ${str(job[key]).trim()}\n` : "");
    return `## ${str(job.name).trim() || str(job.slug)}\n\n${line("When", "trigger")}${line("Where it goes", "channel")}${line("For", "audience")}${line("Why", "why")}${line("How", "logic")}${line("Note", "note")}`;
  });
  return `# Recurring jobs from Grok Bot\n\nThese ran in Grok Bot without a scheduled automation. Treat them as standing duties, and ask the person before scheduling one.\n\n${sections.join("\n")}`;
}

/** A hand-written inventory some Grok Bot backups carry beside agent-data. */
function readHandoffInventory(reader: SourceReader): HandoffInventory | null {
  const inventory = readJson(reader, "scheduled-comms-handoff/inventory.json");
  if (!inventory) return null;
  const rows = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
  const delivery = new Map<string, string>();
  for (const record of rows(inventory.records)) {
    const channel = str(record.channel).trim();
    if (channel && str(record.owner_id) && str(record.slug)) delivery.set(`${str(record.owner_id)}/${str(record.slug)}`, channel);
  }
  const recurring = new Map<string, Record<string, unknown>[]>();
  for (const manual of rows(inventory.manuals)) {
    const owner = new RegExp(`^${UUID}$`).test(str(manual.owner_id)) ? str(manual.owner_id) : "";
    recurring.set(owner, [...(recurring.get(owner) ?? []), manual]);
  }
  return { delivery, recurring };
}

/** profile.md first, then other topic files, then monthly logs, each sorted. */
function readMemory(reader: SourceReader, base: string): SourceMemoryFile[] {
  const dir = `${base}/memory`;
  const topics = reader.list(dir, "file").filter((name) => new RegExp(`^${SLUG}\\.md$`).test(name)).sort();
  const logs = reader.list(`${dir}/log`, "file").filter((name) => new RegExp(`^${MONTH}\\.md$`).test(name)).sort();
  const ordered = [
    ...topics.filter((name) => name === "profile.md"),
    ...topics.filter((name) => name !== "profile.md"),
    ...logs.map((name) => `log/${name}`),
  ];
  return ordered.flatMap((file) => {
    const content = reader.readText(`${dir}/${file}`, { maxBytes: MAX_MEMORY_FILE_BYTES });
    return content?.trim() ? [{ file, sourcePath: `${dir}/${file}`, content }] : [];
  });
}

export interface ReadGrokOptions {
  rules?: ImportRules;
  /** Also read the SKILL.md of each built-in Grok Bot skill (the in-app import offers them). */
  vendorSkillFiles?: boolean;
  /** Also read scheduled-comms-handoff/inventory.json when the backup has one:
   * where each job delivered, and recurring jobs that never had an automation. */
  handoffInventory?: boolean;
  fs?: ReaderFs;
}

export function readGrokBackup(root: string, options: ReadGrokOptions = {}): HarnessSource {
  const rules = options.rules ?? DEFAULT_RULES;
  const reader = createSourceReader(root, GROKBOT_ALLOWLIST, options.fs);
  const agentsDir = "agent-data/agents";
  const agentIds = reader.list(agentsDir, "dir").filter((name) => new RegExp(`^${UUID}$`).test(name));

  const bots: SourceBot[] = [];
  const rooms: SourceRoom[] = [];
  const routines: SourceRoutine[] = [];

  for (const id of agentIds) {
    const base = `${agentsDir}/${id}`;
    const profile = readJson(reader, `${base}/profile.json`);
    const group = readJson(reader, `${base}/group.json`);
    if (group) {
      rooms.push({
        sourceId: id,
        sourcePath: `${base}/group.json`,
        name: str(profile?.name).trim() || "Group room",
        memberSourceIds: Array.isArray(group.memberIds) ? group.memberIds.filter((m): m is string => typeof m === "string") : [],
      });
    } else if (profile) {
      bots.push({
        sourceId: id,
        sourcePath: `${base}/profile.json`,
        name: str(profile.name).trim(),
        title: str(profile.title).trim(),
        persona: str(profile.description).trim(),
        ...(str(profile.avatarShape) ? { avatarShape: str(profile.avatarShape) } : {}),
        ...(str(profile.avatarColor) ? { avatarColor: str(profile.avatarColor) } : {}),
        memory: readMemory(reader, base),
      });
    }

    for (const slug of reader.list(`${base}/automations`, "dir")) {
      if (!new RegExp(`^${SLUG}$`).test(slug)) continue;
      const path = `${base}/automations/${slug}/automation.json`;
      const automation = readJson(reader, path);
      if (!automation) continue;
      const provenance = automation.provenance === "user" || automation.provenance === "untrusted"
        ? automation.provenance
        : "unknown";
      routines.push({
        sourcePath: path,
        slug,
        botSourceId: id,
        name: str(automation.name).trim() || slug,
        prompt: str(automation.prompt).trim(),
        trigger: trigger(automation),
        enabled: automation.enabled === true,
        provenance,
      });
    }
  }

  const skills: SourceSkill[] = [];
  for (const slug of reader.list("agent-data/workflows", "dir")) {
    if (!new RegExp(`^${SLUG}$`).test(slug)) continue;
    const dir = `agent-data/workflows/${slug}`;
    const names = reader.list(dir, "file").filter((name) => name.endsWith(".md") && new RegExp(`^${SLUG}$`).test(name));
    if (!names.includes("SKILL.md")) continue;
    const ordered = ["SKILL.md", ...names.filter((name) => name !== "SKILL.md")];
    skills.push({
      slug,
      sourcePath: `${dir}/SKILL.md`,
      files: ordered.map((file) => ({ file, sourcePath: `${dir}/${file}`, content: reader.readText(`${dir}/${file}`) ?? "" })),
    });
  }

  const vendorSkills = reader.list("agent-data/managed-skills/skills", "dir");
  const vendorSkillFiles: SourceSkill[] = [];
  for (const slug of options.vendorSkillFiles ? vendorSkills : []) {
    if (!new RegExp(`^${SLUG}$`).test(slug)) continue;
    const path = `agent-data/managed-skills/skills/${slug}/SKILL.md`;
    const content = reader.readText(path);
    if (content) vendorSkillFiles.push({ slug, sourcePath: path, files: [{ file: "SKILL.md", sourcePath: path, content }] });
  }
  const active = readJson(reader, `${agentsDir}/active-agent.json`);
  // Grok Bot's Primary Bot ("main agent"), where the backup records one.
  const main = readJson(reader, `${agentsDir}/main-agent.json`);
  const mainAgentId = str(main?.mainAgentId) || str(main?.agentId) || str(active?.mainAgentId);
  const primary = bots.find((bot) => bot.sourceId === mainAgentId);
  const orchestrator = bots.find((bot) => bot.name.toLowerCase() === rules.orchestratorName.toLowerCase());

  const handoff = options.handoffInventory ? readHandoffInventory(reader) : null;
  if (handoff) {
    for (const routine of routines) {
      const delivery = handoff.delivery.get(`${routine.botSourceId}/${routine.slug}`);
      if (delivery) routine.delivery = delivery;
    }
    // A job with no known owner goes to the hub that coordinated the fleet.
    const byBot = new Map<SourceBot, Record<string, unknown>[]>();
    for (const [owner, jobs] of handoff.recurring) {
      const bot = bots.find((candidate) => candidate.sourceId === owner) ?? (owner ? undefined : orchestrator);
      if (bot) byBot.set(bot, [...(byBot.get(bot) ?? []), ...jobs]);
    }
    for (const [bot, jobs] of byBot) {
      if (bot.memory.some((file) => file.file === RECURRING_JOBS_MEMORY)) continue;
      bot.memory.push({ file: RECURRING_JOBS_MEMORY, sourcePath: "scheduled-comms-handoff/inventory.json", content: recurringJobsNote(jobs) });
    }
  }

  return {
    kind: "grokbot",
    root: reader.root,
    bots,
    routines,
    skills,
    rooms,
    vendorSkills,
    ...(options.vendorSkillFiles ? { vendorSkillFiles } : {}),
    ...(orchestrator ? { orchestratorSourceId: orchestrator.sourceId } : {}),
    ...(str(active?.activeAgentId) ? { activeBotSourceId: str(active?.activeAgentId) } : {}),
    ...(primary ? { primaryBotSourceId: primary.sourceId } : {}),
  };
}

/** Frontmatter of a source SKILL.md, parsed as YAML (Grok uses block scalars). */
export function skillFrontmatter(content: string): { name?: string; description?: string; body: string } | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  let data: unknown;
  try {
    data = parseYaml(match[1]!);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  return {
    ...(typeof data.name === "string" ? { name: data.name.trim() } : {}),
    ...(typeof data.description === "string" ? { description: data.description.trim() } : {}),
    body: match[2] ?? "",
  };
}

export type FolderCheck =
  | { ok: true; root: string }
  | { ok: false; code: "path_required" | "not_absolute" | "not_found" | "not_folder" | "not_grokbot" | "not_hermes" | "not_skills"; error: string };

/** Where a typed or picked path points, as a Grok Bot backup root. Choosing
 * the `agent-data` folder itself is accepted and means its parent. */
export function checkBackupFolder(input: unknown): FolderCheck {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, code: "path_required", error: "Choose the folder that holds your Grok Bot backup." };
  }
  if (input.length > 4096 || input.includes("\0")) return { ok: false, code: "not_found", error: "That folder does not exist." };
  let path = input.trim();
  if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
  if (!isAbsolute(path)) {
    return { ok: false, code: "not_absolute", error: "Enter the full path to the backup folder, for example /Users/you/Downloads/grokbot-backup." };
  }
  path = resolve(path);
  if (!existsSync(path)) return { ok: false, code: "not_found", error: "That folder does not exist." };
  if (!statSync(path).isDirectory()) return { ok: false, code: "not_folder", error: "That path is a file. Choose the backup folder instead." };
  const isBackup = (root: string) => {
    const agents = join(root, "agent-data", "agents");
    return existsSync(agents) && statSync(agents).isDirectory();
  };
  if (isBackup(path)) return { ok: true, root: path };
  if (basename(path) === "agent-data" && isBackup(dirname(path))) return { ok: true, root: dirname(path) };
  return {
    ok: false,
    code: "not_grokbot",
    error: "This folder is not a Grok Bot backup. Choose the folder that contains agent-data.",
  };
}
