// Map the neutral harness model onto an Atomic team file (BotMRR Markdown
// package) plus a review report. Nothing is imported here: the CLI writes the
// result to a review folder, and the in-app import (apply.ts) creates the
// items a person picks from a preview.
import {
  BOT_PACKAGE_FORMAT,
  BOT_PACKAGE_VERSION,
  parseBotPackage,
  renderBotPackageMarkdown,
  type BotPackageDefinition,
  type ParsedBotPackage,
} from "../bot-package.ts";
import { isSkillName, parseSkillMd, DESCRIPTION_MAX } from "../skills.ts";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile.ts";
import { cronScheduleLabel } from "../../shared/cron-label.ts";
import { normalizeCronSchedule } from "../../shared/routine-schedule.ts";
import { dedupeSkills } from "./dedupe.ts";
import { skillFrontmatter } from "./grokbot.ts";
import type { HarnessSource, SourceBot, SourceEngine, SourceMcpServer, SourceSkill } from "./model.ts";
import { renderPersonaBody, sectionPersona } from "./persona.ts";
import { memoryLayout, type MemoryFileOut } from "./memory.ts";
import { DEFAULT_RULES, type ImportRules } from "./rules.ts";
import { looksSecret } from "../mcp-import-detect.ts";
import { createSecretReferencer, isSecretFinding, PERSONAL_FINDINGS, scanFields, scanText, type FindingType, type SecretReferencer } from "./secrets.ts";

export type Flag = string;

export interface HeldBackItem {
  kind: "bot" | "routine" | "skill" | "memory" | "mcp-server";
  /** Omitted when the name itself carried a finding. */
  name?: string;
  path: string;
  field: string;
  findings: Array<FindingType | "untrusted-provenance">;
}

export interface DroppedItem {
  kind: "bot" | "routine" | "skill" | "room" | "vendor-skill";
  name: string;
  path?: string;
  reason: string;
}

export interface BotReport {
  key: string;
  /** The source harness's id for this bot (Grok: the agent folder uuid). */
  sourceId: string;
  name: string;
  title: string;
  sourceName: string;
  engine: string;
  chiefOfStaff: boolean;
  /** The source's Primary Bot (Grok Bot's main agent): it merges into Chibi,
   * Atomic's only Primary Bot, and its name and look are not kept. */
  primaryBot?: true;
  routines: string[];
  playbooks: string[];
  skills: string[];
  flags: Flag[];
  /** offerSkipped only: why this bot is offered unticked instead of dropped. */
  offered?: string;
  /** Source facts not carried over, for the person to act on. */
  notes?: string[];
  /** The engine the source ran this bot on, kept unless the person picks another. */
  sourceEngine?: SourceEngine;
}

export interface McpServerReport {
  /** The name in the source; the key the preview and selection use. */
  name: string;
  sourcePath: string;
  spec: SourceMcpServer["spec"];
  enabledInSource: boolean;
  /** Package keys of the converted bots that had it. */
  botKeys: string[];
  flags: Flag[];
}

export interface RoutineReport {
  key: string;
  name: string;
  bot: string;
  /** Key of the owning bot in the package. */
  botKey: string;
  sourcePath: string;
  convertedAs: "routine" | "playbook";
  schedule: string;
  timeZone: string;
  destination: string;
  enabledInSource: boolean;
  flags: Flag[];
}

export interface SkillReport {
  slug: string;
  sourcePath: string;
  files: string[];
  embedded: boolean;
  owners: string[];
  /** Package keys of the bots this skill belongs to, embedded or not. */
  ownerKeys: string[];
  referencedBy: string[];
  flags: Flag[];
  /** offerSkipped only: why this skill is offered unticked instead of dropped. */
  offered?: string;
}

export interface RoomReport {
  key: string;
  name: string;
  sourcePath: string;
  /** Package keys of the members that were converted. */
  memberKeys: string[];
  offered: string;
}

export interface ConversionReport {
  source: { kind: string; label?: string; root: string };
  bots: BotReport[];
  routines: RoutineReport[];
  skills: SkillReport[];
  /** offerSkipped only: group rooms, offered unticked. */
  rooms: RoomReport[];
  dropped: DroppedItem[];
  heldBack: HeldBackItem[];
  mergedSkills: Array<{ slug: string; mergedInto: string }>;
  nearDuplicateSkills: Array<{ a: string; b: string; similarity: number; reason: string }>;
  apps: Array<{ slug: string; label: string; usedBy: string[] }>;
  limits: string[];
  /** secrets: "reference" only. Credentials replaced with `${ENV}` names. */
  secretRefs: SecretRefItem[];
  /** secrets: "reference" only. Personal details kept in converted text. */
  personalDetails: Array<{ kind: HeldBackItem["kind"]; name: string; path: string; field: string; findings: FindingType[] }>;
  /** MCP servers the source used, credentials already replaced. */
  mcpServers: McpServerReport[];
  /** Source-wide facts not carried over. */
  notes: string[];
}

export interface SecretRefItem {
  kind: HeldBackItem["kind"];
  name: string;
  path: string;
  field: string;
  type: FindingType;
  envVar: string;
}

export interface ConversionResult {
  pkg: ParsedBotPackage;
  teamMarkdown: string;
  skillFiles: Array<{ slug: string; files: Array<{ file: string; content: string }> }>;
  /** Each bot's memory laid out as Atomic memory files, already screened. */
  memory: Array<{ botKey: string; files: MemoryFileOut[] }>;
  report: ConversionReport;
}

export interface ConvertOptions {
  rules?: ImportRules;
  includeDisabled?: boolean;
  /** "hold" (default, the CLI review folder): an item with any finding is
   * held back. "reference" (the in-app import): credentials become `${ENV}`
   * references and personal details are reported; an item is held back only
   * when its name or title carries a finding or a credential cannot be
   * replaced. */
  secrets?: "hold" | "reference";
  /** The in-app import: items the review folder leaves out (an empty bot, a
   * personal skill, an exact copy, a group room, Grok Bot's built-in skills)
   * are converted and marked `offered`, for the person to tick. */
  offerSkipped?: boolean;
  /** Reference mode: the referencer to name credentials with, so a later
   * step (the conversation history import) gives the same value the same
   * `${ENV}` name. A fresh one when omitted. */
  referencer?: SecretReferencer;
}

export const OFFERED = {
  emptyBot: "Empty bot with no instructions",
  personalSkill: "Personal skill",
  exactCopy: (of: string) => `Exact copy of ${of}`,
  room: "Group room",
  builtIn: "Built-in Grok Bot skill, written for Grok Bot's own tools; some steps may not work in Atomic",
  builtInOf: (label: string) => `Built-in ${label} skill, written for ${label}'s own tools; some steps may not work in Atomic`,
} as const;

export function slugify(value: string, fallback: string, max = 64): string {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return /^[a-z0-9]/.test(slug) ? slug : fallback;
}

function uniqueKey(base: string, taken: Set<string>, max = 64): string {
  let key = base.slice(0, max);
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, max - String(n).length - 1)}-${n}`;
  taken.add(key);
  return key;
}

/** Rewrite Grok-only tool names to neutral wording and report which ones. */
export function rewriteGrokTools(text: string, rules: ImportRules): { text: string; flags: Flag[] } {
  const flags: Flag[] = [];
  let out = text;
  for (const [tool, wording] of Object.entries(rules.toolRewrites)) {
    const pattern = new RegExp(`\\b${tool}\\b`, "g");
    if (pattern.test(out)) {
      flags.push(`grok-tool-rewritten:${tool}`);
      out = out.replace(pattern, wording);
    }
  }
  if (rules.boxPathPattern.test(out)) flags.push("box-path");
  return { text: out, flags };
}

function engineFor(bot: SourceBot, isOrchestrator: boolean, rules: ImportRules): string {
  if (bot.engine && !isOrchestrator) return bot.engine.label;
  for (const rule of rules.engines) {
    if (rule.orchestrator && isOrchestrator) return rule.engine;
    if (rule.name && rule.name.test(bot.name)) return rule.engine;
  }
  return rules.defaultEngine;
}

function yamlQuoted(value: string): string {
  return `"${value.replace(/[\\"]/g, (ch) => (ch === '"' ? "'" : "/"))}"`;
}

function mentions(text: string, skill: SourceSkill, displayName?: string): boolean {
  const lower = text.toLowerCase();
  if (new RegExp(`(^|[^a-z0-9-])${skill.slug}([^a-z0-9-]|$)`).test(lower)) return true;
  return Boolean(displayName && displayName.length >= 6 && lower.includes(displayName.toLowerCase()));
}

function destinationOf(prompt: string, botName: string, rules: ImportRules): string {
  const apps = rules.apps.filter((app) => app.pattern.test(prompt)).map((app) => app.label);
  return apps.length ? `${botName} chat; mentions ${apps.join(", ")}` : `${botName} chat`;
}

/** Minutes between runs as a cron expression, for cadences outside the
 * interval schedule's range. Hours and days start on the hour and at 09:00. */
export function intervalCron(minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes <= 0) return null;
  if (minutes < 60) return 60 % minutes === 0 ? (minutes === 1 ? "* * * * *" : `*/${minutes} * * * *`) : null;
  if (minutes % 60) return null;
  const hours = minutes / 60;
  if (hours < 24) return 24 % hours === 0 ? (hours === 1 ? "0 * * * *" : `0 */${hours} * * *`) : null;
  if (hours === 24) return "0 9 * * *";
  if (hours === 168) return "0 9 * * 1";
  return null;
}

/** An MCP server with each credential replaced by an `${ENV}` reference: env
 * and header values named like a credential or shaped like one, and
 * credentials inside arguments and URLs. Without a referencer (the review
 * folder) the same references are made with a private one. */
export function screenMcpServer(
  server: SourceMcpServer,
  referencer: SecretReferencer | null,
): { spec: SourceMcpServer["spec"]; refs: Array<{ type: FindingType; envVar: string }> } | { findings: FindingType[] } {
  const namer = referencer ?? createSecretReferencer();
  const refs: Array<{ type: FindingType; envVar: string }> = [];
  const add = (ref: { type: FindingType; envVar: string }) => {
    if (!refs.some((known) => known.envVar === ref.envVar)) refs.push(ref);
  };
  const credentialName = /(key|token|secret|passw|pwd|auth|cred|bearer|cookie|session|private|signature|\bpat\b)/i;
  const values = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([name, value]) => {
    if (!value || /^\$\{[^}]+\}$/.test(value)) return [name, value];
    if (credentialName.test(name) || looksSecret(value) || scanText(value).some(isSecretFinding)) {
      const referenced = namer.reference(value, name);
      add(referenced.ref);
      return [name, referenced.text];
    }
    return [name, value];
  }));
  const text = (value: string) => {
    const redacted = namer.redact(value);
    for (const ref of redacted.refs) add(ref);
    return redacted.text;
  };
  const spec: SourceMcpServer["spec"] = "url" in server.spec
    ? { type: server.spec.type, url: text(server.spec.url), headers: values(server.spec.headers) }
    : {
      command: server.spec.command,
      args: server.spec.args.map((arg, index, all) => {
        const flag = all[index - 1] ?? "";
        const afterSecretFlag = /^--?[A-Za-z0-9_-]+$/.test(flag) && credentialName.test(flag) && !arg.startsWith("-");
        if (afterSecretFlag || looksSecret(arg)) {
          const referenced = namer.reference(arg, afterSecretFlag ? flag.replace(/^-+/, "") : `${server.name}_arg`);
          add(referenced.ref);
          return referenced.text;
        }
        return text(arg);
      }),
      env: values(server.spec.env),
    };
  // The review folder holds back personal details too; the in-app import keeps them.
  const findings = scanText(JSON.stringify(spec)).filter((type) => !referencer || isSecretFinding(type));
  return findings.length ? { findings } : { spec, refs };
}

export function convertHarness(source: HarnessSource, options: ConvertOptions = {}): ConversionResult {
  const rules = options.rules ?? DEFAULT_RULES;
  const label = source.label ?? "Grok Bot";
  const isGrok = source.kind === "grokbot";
  const report: ConversionReport = {
    source: { kind: source.kind, label, root: source.root },
    bots: [],
    routines: [],
    skills: [],
    rooms: [],
    dropped: [],
    heldBack: [],
    mergedSkills: [],
    nearDuplicateSkills: [],
    apps: [],
    limits: [],
    secretRefs: [],
    personalDetails: [],
    mcpServers: [],
    notes: [...(source.notes ?? [])],
  };
  const hold = (item: HeldBackItem) => report.heldBack.push(item);
  const rewriteTools = (text: string) => (isGrok ? rewriteGrokTools(text, rules) : { text, flags: [] as Flag[] });
  const referencer = options.secrets === "reference" ? options.referencer ?? createSecretReferencer() : null;

  /** Screen one item's text. Returns its content fields (credentials
   * replaced in reference mode), or null when the item is held back. */
  const screen = (item: {
    kind: HeldBackItem["kind"];
    name: string;
    path: string | ((field: string) => string);
    identity: Record<string, string>;
    content: Record<string, string>;
    label?: (field: string) => string;
  }): Record<string, string> | null => {
    const pathOf = (field: string) => (typeof item.path === "string" ? item.path : item.path(field));
    const label = item.label ?? ((field: string) => field);
    const holdAll = (findings: Array<{ field: string; types: FindingType[] }>) => {
      const nameFlagged = findings.some((finding) => finding.field === "name");
      for (const finding of findings) {
        hold({ kind: item.kind, ...(nameFlagged ? {} : { name: item.name }), path: pathOf(finding.field), field: label(finding.field), findings: finding.types });
      }
      return null;
    };
    if (!referencer) {
      const findings = scanFields({ ...item.identity, ...item.content });
      return findings.length ? holdAll(findings) : { ...item.content };
    }
    const identityFindings = scanFields(item.identity);
    if (identityFindings.length) return holdAll(identityFindings);
    const out: Record<string, string> = {};
    const stuck: Array<{ field: string; types: FindingType[] }> = [];
    const refs: SecretRefItem[] = [];
    const personal: ConversionReport["personalDetails"] = [];
    for (const [field, value] of Object.entries(item.content)) {
      if (!value) {
        out[field] = value;
        continue;
      }
      const redacted = referencer.redact(value);
      if (redacted.remaining.length) {
        stuck.push({ field, types: redacted.remaining });
        continue;
      }
      out[field] = redacted.text;
      for (const ref of redacted.refs) refs.push({ kind: item.kind, name: item.name, path: pathOf(field), field: label(field), ...ref });
      const details = scanText(redacted.text).filter((type) => PERSONAL_FINDINGS.has(type));
      if (details.length) personal.push({ kind: item.kind, name: item.name, path: pathOf(field), field: label(field), findings: details });
    }
    if (stuck.length) return holdAll(stuck);
    report.secretRefs.push(...refs);
    report.personalDetails.push(...personal);
    return out;
  };

  // ── bots ────────────────────────────────────────────────────────────
  const agentKeys = new Set<string>();
  const botKeyBySource = new Map<string, string>();
  const botNameByKey = new Map<string, string>();
  const agents: BotPackageDefinition["agents"] = [];
  const botReports = new Map<string, BotReport>();
  const botTexts = new Map<string, string>(); // key -> text used for skill/app references
  // A bot's notes and logs name the skills it used; they count for skills only.
  const memoryTexts = new Map<string, string>();
  const memory: ConversionResult["memory"] = [];
  const personaSections = new Map<string, ReturnType<typeof sectionPersona>>();
  const orchestratorId = source.orchestratorSourceId;

  const botsInOrder = [...source.bots].sort((a, b) =>
    a.sourceId === orchestratorId ? -1 : b.sourceId === orchestratorId ? 1 : a.name.localeCompare(b.name),
  );
  for (const bot of botsInOrder) {
    const emptyBot = !bot.persona && (rules.dropEmptyBotsNamed.includes(bot.name) || !bot.name);
    if (emptyBot && !(options.offerSkipped && bot.name)) {
      report.dropped.push({ kind: "bot", name: bot.name || "(unnamed)", path: bot.sourcePath, reason: "empty bot (no persona)" });
      continue;
    }
    const screened = screen({
      kind: "bot",
      name: bot.name,
      path: bot.sourcePath,
      identity: { name: bot.name, title: bot.title },
      content: { description: bot.persona },
    });
    if (!screened) continue;
    const persona = screened.description ?? "";
    const isOrchestrator = bot.sourceId === orchestratorId;
    const name = isOrchestrator ? rules.orchestratorRename.name : bot.name;
    const title = isOrchestrator ? rules.orchestratorRename.title : bot.title;
    const key = isOrchestrator ? uniqueKey(slugify(name, "chibi"), agentKeys) : uniqueKey(slugify(bot.name, "bot"), agentKeys);
    const flags: Flag[] = [];
    if (!persona) flags.push("empty-persona");
    const rewritten = rewriteTools(persona);
    flags.push(...rewritten.flags);
    const color = bot.avatarColor ? rules.colors[bot.avatarColor.toLowerCase()] : undefined;
    if (!color) flags.push("avatar-color-default");
    else if (!color.exact) flags.push(`avatar-color-approximated:${bot.avatarColor}->${color.color}`);
    const shape = bot.avatarShape ? rules.shapes[bot.avatarShape.toLowerCase()] : undefined;
    if (bot.avatarShape && !shape) flags.push(`avatar-shape-unmapped:${bot.avatarShape}`);
    else if (shape && !shape.exact) flags.push(`avatar-shape-approximated:${bot.avatarShape}->${shape.body}`);
    const engine = engineFor(bot, isOrchestrator, rules);
    flags.push("engine-not-carried");

    botKeyBySource.set(bot.sourceId, key);
    botNameByKey.set(key, name);
    botTexts.set(key, rewritten.text);
    personaSections.set(key, sectionPersona(rewritten.text));
    // Only the in-app import writes memory; the CLI review folder leaves it out.
    if (referencer && bot.memory.length) {
      const screenedMemory = screen({
        kind: "memory",
        name: bot.name,
        path: (field) => bot.memory.find((file) => file.file === field)?.sourcePath ?? bot.sourcePath,
        identity: {},
        content: Object.fromEntries(bot.memory.map((file) => [file.file, file.content])),
        label: (field) => `memory/${field}`,
      });
      if (screenedMemory) {
        const files = bot.memory.map((file) => ({ file: file.file, content: screenedMemory[file.file] ?? "" })).filter((file) => file.content.trim());
        memory.push({ botKey: key, files: memoryLayout(files, { label, prefix: source.kind }) });
        memoryTexts.set(key, files.map((file) => file.content).join("\n"));
      }
    }
    agents.push({
      key,
      name: name.slice(0, BOT_PROFILE_LIMITS.name),
      ...(title ? { title: title.slice(0, BOT_PROFILE_LIMITS.title) } : {}),
      description: "", // rendered below, once routines are known
      ...(rewritten.text ? { soul: rewritten.text } : {}),
      appearance: {
        color: color?.color ?? rules.defaultColor,
        ...(shape ? { mascotBody: shape.body } : {}),
      },
    });
    botReports.set(key, {
      key,
      sourceId: bot.sourceId,
      name,
      title,
      sourceName: bot.name,
      engine,
      chiefOfStaff: isOrchestrator,
      ...(bot.sourceId === source.primaryBotSourceId && !isOrchestrator ? { primaryBot: true as const } : {}),
      routines: [],
      playbooks: [],
      skills: [],
      flags,
      ...(emptyBot ? { offered: OFFERED.emptyBot } : {}),
      ...(bot.notes?.length ? { notes: [...bot.notes] } : {}),
      ...(bot.engine && !isOrchestrator ? { sourceEngine: bot.engine } : {}),
    });
  }
  const droppedBotIds = new Set(
    source.bots.filter((bot) => !botKeyBySource.has(bot.sourceId)).map((bot) => bot.sourceId),
  );

  // ── routines ────────────────────────────────────────────────────────
  const routineKeys = new Set<string>();
  const playbookKeys = new Set<string>();
  const routines: NonNullable<BotPackageDefinition["routines"]> = [];
  const playbooks: NonNullable<BotPackageDefinition["playbooks"]> = [];
  const schedulesByBot = new Map<string, string[]>();

  for (const routine of [...source.routines].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))) {
    const botKey = botKeyBySource.get(routine.botSourceId);
    if (!botKey) {
      const bot = source.bots.find((candidate) => candidate.sourceId === routine.botSourceId);
      report.dropped.push({
        kind: "routine",
        name: routine.name,
        path: routine.sourcePath,
        reason: droppedBotIds.has(routine.botSourceId) && bot && report.heldBack.some((item) => item.path === bot.sourcePath)
          ? "owner bot held back for review"
          : "owner bot not converted",
      });
      continue;
    }
    if (!routine.enabled && !options.includeDisabled) {
      report.dropped.push({ kind: "routine", name: routine.name, path: routine.sourcePath, reason: "disabled in the source (use --include-disabled to convert)" });
      continue;
    }
    const screened = screen({
      kind: "routine",
      name: routine.name,
      path: routine.sourcePath,
      identity: { name: routine.name },
      content: { prompt: routine.prompt, ...(routine.delivery ? { delivery: routine.delivery } : {}) },
    });
    if (!screened) continue;
    const delivered = screened.delivery ? `\n\nIn ${label}, this job delivered its result to: ${screened.delivery.replace(/\s+/g, " ").trim()}.` : "";
    const withSkills = routine.skills?.length ? `\n\nUse these skills for this job: ${routine.skills.join(", ")}.` : "";
    const prompt = screened.prompt ? `${screened.prompt}${withSkills}${delivered}` : "";
    if (routine.provenance === "untrusted" && rules.untrustedRoutines === "hold") {
      hold({ kind: "routine", name: routine.name, path: routine.sourcePath, field: "provenance", findings: ["untrusted-provenance"] });
      continue;
    }
    if (!prompt) {
      report.dropped.push({ kind: "routine", name: routine.name, path: routine.sourcePath, reason: "empty prompt" });
      continue;
    }
    const flags: Flag[] = [];
    if (routine.provenance === "untrusted") flags.push("untrusted-provenance:review-before-enabling");
    if (routine.provenance === "unknown") flags.push("unknown-provenance");
    if (!routine.enabled) flags.push("disabled-in-source");
    if (routine.modelHint) flags.push(`model-in-source:${routine.modelHint}`);
    flags.push(...(routine.flags ?? []));
    const rewritten = rewriteTools(prompt);
    flags.push(...rewritten.flags);
    const botName = botNameByKey.get(botKey)!;
    const botReport = botReports.get(botKey)!;
    botTexts.set(botKey, `${botTexts.get(botKey)}\n${rewritten.text}`);

    let cron = routine.trigger.type === "cron" ? routine.trigger : null;
    let interval: { type: "interval"; everyMinutes: number; anchorAt: number } | null = null;
    if (routine.trigger.type === "interval") {
      const minutes = routine.trigger.minutes;
      if (Number.isInteger(minutes) && minutes >= 5 && minutes <= 1_440) {
        interval = { type: "interval", everyMinutes: minutes, anchorAt: routine.trigger.anchorAt ?? Date.now() };
      } else {
        const expression = intervalCron(minutes);
        if (!expression) {
          report.dropped.push({ kind: "routine", name: routine.name, path: routine.sourcePath, reason: `interval of ${minutes} minutes has no Atomic equivalent` });
          continue;
        }
        flags.push(`interval-converted:every-${minutes}m`);
        cron = { type: "cron", expression };
      }
    }
    if (cron || interval) {
      const timeZone = cron?.timeZone ?? rules.timeZone;
      if (cron?.timeZone && isGrok) flags.push("cron-tz-prefix-stripped");
      if (cron && timeZone !== rules.timeZone) flags.push(`non-default-timezone:${timeZone}`);
      let schedule: NonNullable<BotPackageDefinition["routines"]>[number]["schedule"];
      if (interval) schedule = interval;
      else {
        try {
          schedule = normalizeCronSchedule({ type: "cron", expression: cron!.expression, timeZone });
        } catch (error) {
          report.dropped.push({
            kind: "routine",
            name: routine.name,
            path: routine.sourcePath,
            reason: `cron schedule not accepted by Atomic: ${error instanceof Error ? error.message : "invalid"}`,
          });
          continue;
        }
      }
      const key = uniqueKey(slugify(`${botKey}-${routine.slug}`, "routine"), routineKeys);
      routines.push({
        key,
        name: routine.name.slice(0, 80),
        agent: botKey,
        prompt: rewritten.text.slice(0, 20_000),
        runOn: "maus",
        schedule,
        durationMinutes: rules.routineDurationMinutes,
        enabledAfterInstall: false,
      });
      if (rewritten.text.length > 20_000) flags.push("prompt-truncated");
      const label = schedule.type === "cron" ? cronScheduleLabel(schedule) : `Every ${interval!.everyMinutes} minutes`;
      const where = schedule.type === "cron" ? ` (${timeZone})` : "";
      schedulesByBot.set(botKey, [...(schedulesByBot.get(botKey) ?? []), `Routine "${routine.name}": ${label}${where}, paused on import.`]);
      botReport.routines.push(key);
      report.routines.push({
        key,
        name: routine.name,
        bot: botName,
        botKey,
        sourcePath: routine.sourcePath,
        convertedAs: "routine",
        schedule: schedule.type === "cron" ? `${label} (\`${schedule.expression}\`)` : label,
        timeZone: schedule.type === "cron" ? timeZone : "n/a (interval)",
        destination: destinationOf(rewritten.text, botName, rules),
        enabledInSource: routine.enabled,
        flags,
      });
      continue;
    }

    if (routine.trigger.type === "slack") {
      // Team files carry only scheduled routines. The nearest portable form
      // of an event-triggered job is a playbook the bot uses when the event
      // is handed to it; wiring the Slack event itself is a manual step.
      const where = routine.trigger.channel === "*" ? "any channel" : `channel ${routine.trigger.channel}`;
      const trigger = `Slack ${routine.trigger.match === "mention" ? "mention" : "message"} in ${where}`;
      flags.push("slack-trigger-unsupported:converted-to-playbook");
      const key = uniqueKey(slugify(`${botKey}-${routine.slug}`, "playbook"), playbookKeys);
      playbooks.push({
        key,
        name: routine.name.slice(0, 100),
        summary: `Converted from a ${label} Slack-triggered automation (${trigger}). Wire the trigger manually in Atomic.`.slice(0, 300),
        triggers: [trigger.slice(0, 100)],
        instructions: rewritten.text.slice(0, 24_000),
      });
      schedulesByBot.set(botKey, [...(schedulesByBot.get(botKey) ?? []), `Playbook "${routine.name}": ${trigger} (trigger not wired on import).`]);
      botReport.playbooks.push(key);
      report.routines.push({
        key,
        name: routine.name,
        bot: botName,
        botKey,
        sourcePath: routine.sourcePath,
        convertedAs: "playbook",
        schedule: trigger,
        timeZone: "n/a (event trigger)",
        destination: destinationOf(rewritten.text, botName, rules),
        enabledInSource: routine.enabled,
        flags,
      });
      continue;
    }

    report.dropped.push({ kind: "routine", name: routine.name, path: routine.sourcePath, reason: `unsupported trigger type: ${"kind" in routine.trigger ? routine.trigger.kind : routine.trigger.type}` });
  }

  // ── skills ──────────────────────────────────────────────────────────
  const personal = new Set(rules.personalSkills);
  const offeredSkill = new Map<string, string>();
  const candidates = source.skills.filter((skill) => {
    if (!personal.has(skill.slug)) return true;
    if (options.offerSkipped) {
      offeredSkill.set(skill.slug, OFFERED.personalSkill);
      return true;
    }
    report.dropped.push({ kind: "skill", name: skill.slug, path: skill.sourcePath, reason: "personal skill" });
    return false;
  });
  const deduped = dedupeSkills(candidates, rules);
  const { merged, nearDuplicates } = deduped;
  const kept = [...deduped.kept];
  for (const [slug, into] of merged) {
    report.mergedSkills.push({ slug, mergedInto: into });
    const copyOwners = candidates.find((skill) => skill.slug === slug)?.ownerSourceIds;
    const target = kept.find((skill) => skill.slug === into);
    if (copyOwners && target?.ownerSourceIds && !options.offerSkipped) {
      target.ownerSourceIds = [...new Set([...target.ownerSourceIds, ...copyOwners])];
    }
    if (options.offerSkipped) {
      const copy = candidates.find((skill) => skill.slug === slug);
      if (copy) {
        kept.push(copy);
        offeredSkill.set(slug, OFFERED.exactCopy(into));
        continue;
      }
    }
    report.dropped.push({ kind: "skill", name: slug, path: candidates.find((skill) => skill.slug === slug)?.sourcePath ?? slug, reason: `exact duplicate of ${into} (merged)` });
  }
  // Grok Bot's built-in skills, read only for the in-app import.
  const customSlugs = new Set(kept.map((skill) => skill.slug));
  for (const vendor of options.offerSkipped ? source.vendorSkillFiles ?? [] : []) {
    if (customSlugs.has(vendor.slug)) continue;
    kept.push(vendor);
    offeredSkill.set(vendor.slug, isGrok ? OFFERED.builtIn : OFFERED.builtInOf(label));
  }
  report.nearDuplicateSkills.push(...nearDuplicates);
  const nearDupFlags = new Map<string, string[]>();
  for (const pair of nearDuplicates) {
    nearDupFlags.set(pair.a, [...(nearDupFlags.get(pair.a) ?? []), `near-duplicate-of:${pair.b}`]);
    nearDupFlags.set(pair.b, [...(nearDupFlags.get(pair.b) ?? []), `near-duplicate-of:${pair.a}`]);
  }

  interface ConvertedSkill {
    slug: string;
    sourcePath: string;
    files: Array<{ file: string; content: string }>;
    description: string;
    referencedBy: string[];
    flags: Flag[];
  }
  const converted: ConvertedSkill[] = [];
  for (const skill of kept) {
    if (!isSkillName(skill.slug)) {
      report.dropped.push({ kind: "skill", name: skill.slug, path: skill.sourcePath, reason: "folder name is not a valid skill name" });
      continue;
    }
    const screened = screen({
      kind: "skill",
      name: skill.slug,
      path: (field) => skill.files.find((file) => file.file === field)?.sourcePath ?? skill.sourcePath,
      identity: {},
      content: Object.fromEntries(skill.files.map((file) => [file.file, file.content])),
      label: (field) => (field === "SKILL.md" ? "SKILL.md" : "reference file"),
    });
    if (!screened) continue;
    const sourceFiles = skill.files.map((file) => ({ ...file, content: screened[file.file] ?? "" }));
    const main = skillFrontmatter(sourceFiles[0]!.content);
    if (!main?.description) {
      report.dropped.push({ kind: "skill", name: skill.slug, path: skill.sourcePath, reason: "SKILL.md has no readable frontmatter description" });
      continue;
    }
    const flags: Flag[] = [...(nearDupFlags.get(skill.slug) ?? [])];
    let description = main.description.replace(/\s+/g, " ").trim();
    if (description.length > DESCRIPTION_MAX) {
      description = `${description.slice(0, DESCRIPTION_MAX - 3).trimEnd()}...`;
      flags.push("description-truncated");
    }
    if (main.name && main.name !== skill.slug) flags.push("frontmatter-name-normalized-to-slug");
    const body = rewriteTools(main.body);
    flags.push(...body.flags);
    const skillMd = `---\nname: ${skill.slug}\ndescription: ${yamlQuoted(description)}\n---\n${body.text.startsWith("\n") ? "" : "\n"}${body.text}`;
    const parsed = parseSkillMd(skillMd);
    if ("error" in parsed) {
      report.dropped.push({ kind: "skill", name: skill.slug, path: skill.sourcePath, reason: `normalized SKILL.md is invalid: ${parsed.error}` });
      continue;
    }
    const files = [{ file: "SKILL.md", content: skillMd }];
    for (const extra of sourceFiles.slice(1)) {
      const rewritten = rewriteTools(extra.content);
      for (const flag of rewritten.flags) if (!flags.includes(flag)) flags.push(flag);
      files.push({ file: extra.file, content: rewritten.text });
    }
    if (files.length > 1) flags.push("reference-files-not-installed-by-atomic");
    const aliases = [skill.slug, ...[...merged].filter(([slug, into]) => into === skill.slug && !offeredSkill.has(slug)).map(([slug]) => slug)];
    const referencedBy = skill.ownerSourceIds
      ? skill.ownerSourceIds.map((id) => botKeyBySource.get(id)).filter((key): key is string => Boolean(key))
      : [...botTexts].filter(([key, text]) =>
        aliases.some((alias) => mentions(`${text}\n${memoryTexts.get(key) ?? ""}`, { ...skill, slug: alias }, main.name)),
      ).map(([key]) => key);
    converted.push({ slug: skill.slug, sourcePath: skill.sourcePath, files, description: parsed.description, referencedBy, flags });
  }

  const orchestratorKey = orchestratorId ? botKeyBySource.get(orchestratorId) : undefined;
  const embedOrder = [...converted].sort((a, b) =>
    Number(b.referencedBy.length > 0) - Number(a.referencedBy.length > 0) || a.slug.localeCompare(b.slug),
  );
  const packageSkills: NonNullable<BotPackageDefinition["skills"]>["entries"] = [];
  const agentSkills = new Map<string, string[]>();
  for (const skill of embedOrder) {
    const owned = source.skills.concat(source.vendorSkillFiles ?? []).some((candidate) => candidate.slug === skill.slug && candidate.ownerSourceIds);
    const owners = skill.referencedBy.length || owned
      ? skill.referencedBy
      : rules.unreferencedSkillOwner === "orchestrator" && orchestratorKey
        ? [orchestratorKey]
        : [];
    const embeddable = owners.length > 0 && packageSkills.length < rules.maxEmbeddedSkills &&
      owners.every((owner) => (agentSkills.get(owner)?.length ?? 0) < rules.maxEmbeddedSkills);
    if (embeddable) {
      packageSkills.push({
        name: skill.slug,
        description: skill.description,
        source: `${source.kind}:${isGrok ? "workflows/" : "skills/"}${skill.slug}`,
        instructions: skill.files[0]!.content,
      });
      for (const owner of owners) {
        agentSkills.set(owner, [...(agentSkills.get(owner) ?? []), skill.slug]);
        botReports.get(owner)!.skills.push(skill.slug);
      }
      if (!skill.referencedBy.length) skill.flags.push("assigned-to-orchestrator:not-referenced-by-any-bot");
    } else {
      skill.flags.push(owners.length ? `not-embedded:package-limit-${rules.maxEmbeddedSkills}` : "not-embedded:no-owner");
    }
    report.skills.push({
      slug: skill.slug,
      sourcePath: skill.sourcePath,
      files: skill.files.map((file) => file.file),
      embedded: embeddable,
      owners: embeddable ? owners.map((owner) => botNameByKey.get(owner)!) : [],
      ownerKeys: owners,
      referencedBy: skill.referencedBy.map((owner) => botNameByKey.get(owner)!),
      flags: skill.flags,
      ...(offeredSkill.has(skill.slug) ? { offered: offeredSkill.get(skill.slug)! } : {}),
    });
  }
  if (source.bots.length && converted.length > packageSkills.length) {
    report.limits.push(
      `Team files carry at most ${rules.maxEmbeddedSkills} skills; ${converted.length - packageSkills.length} converted skill(s) are only in skills/ and must be installed per bot.`,
    );
  }

  // ── rooms and vendor skills ─────────────────────────────────────────
  const rooms: NonNullable<BotPackageDefinition["rooms"]> = [];
  const roomKeys = new Set<string>();
  for (const room of source.rooms) {
    const members = room.memberSourceIds.map((id) => botKeyBySource.get(id)).filter((key): key is string => Boolean(key));
    if (options.offerSkipped && members.length) {
      report.rooms.push({ key: uniqueKey(slugify(room.name, "room"), roomKeys), name: room.name.slice(0, 100), sourcePath: room.sourcePath, memberKeys: members, offered: OFFERED.room });
      continue;
    }
    if (!rules.convertRooms || !members.length) {
      report.dropped.push({ kind: "room", name: room.name, path: room.sourcePath, reason: members.length ? rules.droppedRoomReason : "no converted members" });
      continue;
    }
    rooms.push({
      key: uniqueKey(slugify(room.name, "room"), roomKeys),
      name: room.name.slice(0, 100),
      members,
      defaultResponder: orchestratorKey && members.includes(orchestratorKey)
        ? { kind: "agent", agent: orchestratorKey }
        : { kind: "mentions" },
    });
  }
  for (const vendor of source.vendorSkills) {
    if (options.offerSkipped && report.skills.some((skill) => skill.slug === vendor && skill.offered === OFFERED.builtIn)) continue;
    if (options.offerSkipped && report.skills.some((skill) => skill.slug === vendor && skill.offered)) continue;
    report.dropped.push({ kind: "vendor-skill", name: vendor, path: isGrok ? `agent-data/managed-skills/skills/${vendor}` : vendor, reason: "vendor stock skill (not read)" });
  }

  // ── bot bodies, apps ────────────────────────────────────────────────
  for (const agent of agents) {
    const bot = botReports.get(agent.key)!;
    const body = renderPersonaBody(personaSections.get(agent.key)!, schedulesByBot.get(agent.key) ?? []);
    const engineLine = `**Recommended engine:** ${bot.engine}. Team files cannot set an engine; choose it on the bot after import.`;
    agent.description = `${body}\n\n${engineLine}`;
    if (agent.description.length > BOT_PROFILE_LIMITS.description) {
      agent.description = engineLine;
      bot.flags.push("body-too-long:sections-kept-in-standing-instructions-only");
      agent.soul = `${body}\n\n${agent.soul ?? ""}`.trim();
    }
    if (agent.soul && Buffer.byteLength(agent.soul, "utf8") > BOT_PROFILE_LIMITS.soul) {
      throw new Error(`Standing instructions for ${agent.name} exceed the Atomic limit`);
    }
    const assigned = agentSkills.get(agent.key);
    if (assigned?.length) agent.skills = assigned;
    if (bot.playbooks.length) agent.playbooks = bot.playbooks;
  }

  const allText = new Map<string, string>(botTexts);
  for (const skill of converted) allText.set(`skill:${skill.slug}`, skill.files.map((f) => f.content).join("\n"));
  for (const app of rules.apps) {
    const usedBy = [...allText].filter(([, text]) => app.pattern.test(text)).map(([key]) =>
      key.startsWith("skill:") ? `skill ${key.slice(6)}` : botNameByKey.get(key)!,
    );
    if (usedBy.length) report.apps.push({ slug: app.slug, label: app.label, usedBy });
  }

  // ── MCP servers ─────────────────────────────────────────────────────
  for (const server of source.mcpServers ?? []) {
    const botKeys = server.botSourceIds.map((id) => botKeyBySource.get(id)).filter((key): key is string => Boolean(key));
    if (!botKeys.length) continue;
    const spec = screenMcpServer(server, referencer);
    if ("findings" in spec) {
      hold({ kind: "mcp-server", name: server.name, path: server.sourcePath, field: "mcp_servers", findings: spec.findings });
      continue;
    }
    for (const ref of spec.refs) report.secretRefs.push({ kind: "mcp-server", name: server.name, path: server.sourcePath, field: "env", ...ref });
    report.mcpServers.push({
      name: server.name,
      sourcePath: server.sourcePath,
      spec: spec.spec,
      enabledInSource: server.enabledInSource,
      botKeys,
      flags: spec.refs.length ? ["secrets-referenced"] : [],
    });
  }

  if (source.bots.length && !agents.length) throw new Error("Nothing to convert: every bot was dropped or held back");
  if (!orchestratorKey) report.limits.push("No Chief of Staff could be set: the orchestrator bot was not converted.");
  report.bots = [...botReports.values()];

  const definition: BotPackageDefinition = {
    id: `${source.kind}-fleet-import`,
    release: "1.0.0",
    name: isGrok ? "Grok Bot Fleet" : `${label} Profiles`,
    tagline: `The ${label} ${isGrok ? "fleet" : "profiles"}, converted for review before import into Atomic.`,
    summary:
      `Converted from ${isGrok ? "a Grok Bot fleet backup" : `${label} profiles`} by the Atomic harness importer. Personas, custom skills and schedules came from the source; every routine is paused. Read REPORT.md in the review folder before importing.`,
    category: "Operations",
    author: { name: "Chibitek, Inc." },
    license: "Proprietary (Chibitek internal)",
    outcomes: [
      `Recreate the ${label} ${isGrok ? "fleet" : "profiles"} as Atomic bots with their original personas`,
      "Keep every converted routine paused until a person reviews and enables it",
    ],
    setupMinutes: Math.min(240, Math.max(5, agents.length * 2)),
    requirements: {
      apps: report.apps.slice(0, 30).map((app) => ({
        slug: app.slug,
        label: app.label,
        reason: `Mentioned by ${app.usedBy.slice(0, 4).join(", ")}${app.usedBy.length > 4 ? ` and ${app.usedBy.length - 4} more` : ""}`.slice(0, 240),
        optional: true,
      })),
      capabilities: [],
    },
    agents,
    ...(orchestratorKey ? { chiefOfStaff: orchestratorKey } : {}),
    ...(rooms.length ? { rooms } : {}),
    ...(routines.length ? { routines } : {}),
    ...(playbooks.length ? { playbooks } : {}),
    ...(packageSkills.length ? { skills: { version: 1 as const, entries: packageSkills } } : {}),
  };
  if (routines.length > 50) throw new Error("More than 50 routines: split the import");

  const pkg = parseBotPackage({ format: BOT_PACKAGE_FORMAT, version: BOT_PACKAGE_VERSION, package: definition });
  const teamMarkdown = renderBotPackageMarkdown(pkg);
  return {
    pkg,
    teamMarkdown,
    skillFiles: converted.map((skill) => ({ slug: skill.slug, files: skill.files })),
    memory: memory.filter((entry) => agents.some((agent) => agent.key === entry.botKey)),
    report,
  };
}
