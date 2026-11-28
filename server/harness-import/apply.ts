// In-app Grok Bot import: preview a backup, then create the chosen bots,
// skills and routines through the same store, skill and routine calls the
// rest of the app uses. The client only ever names package keys; the server
// re-reads the backup for both steps, so no persona text or credential
// crosses the wire, and every credential arrives as an `${ENV}` reference.

import { packageAgentAsMember } from "../bot-package.ts";
import type { BotRecord } from "../store.ts";
import type { ModelSelection } from "../../shared/wire.ts";
import type { RoutineInput } from "../routines.ts";
import { parseSkillMd, SKILL_FILE_MAX_BYTES } from "../skills.ts";
import { maskedMcpTarget, mcpTargetKey } from "../mcp-import-detect.ts";
import { mcpServerNameError, parseMcpServerMutation, parseStoredMcpServer, slugMcpName, type StoredMcpServer } from "../mcp-registry.ts";
import { importedMemberProfile } from "../team-manifest.ts";
import { takeImportName } from "../../shared/import-name.ts";
import { appsByBot, importedBotMcpServers, type AppConnectionStatus, type BotApp } from "./connections.ts";
import { convertHarness, type ConversionResult } from "./convert.ts";
import { chooseEngine, engineIntent, engineOptions, harnessOption, type EngineCandidate, type EngineIntent, type EngineOption } from "./engine-policy.ts";
import { readGrokBackup } from "./grokbot.ts";
import { DEFAULT_RULES, type ImportRules } from "./rules.ts";
import type { HistoryDeps } from "./history.ts";
import { isSecretFinding, maskedHint, scanText, type SecretReferencer } from "./secrets.ts";

export const GROKBOT_PACKAGE_ID = "grokbot-fleet-import";
/** Webhooks are matched by name on re-import; the name stays under the 80-character cap. */
export const webhookName = (jobName: string) => jobName.trim().slice(0, 80);
export const grokSourceRef = (sourceId: string) => `grokbot:${sourceId}`;

/** Which source harness an import came from, as the workspace records it. */
export interface ImportIdentity {
  kind: string;
  label: string;
  packageId: string;
}

export const GROKBOT_IDENTITY: ImportIdentity = { kind: "grokbot", label: "Grok Bot", packageId: GROKBOT_PACKAGE_ID };

export const importIdentity = (result: ConversionResult): ImportIdentity => ({
  kind: result.report.source.kind,
  label: result.report.source.label ?? GROKBOT_IDENTITY.label,
  packageId: result.pkg.package.id,
});

/** A source with no bots (skills from command-line tools) puts its skills on
 * Chibi, the Primary Bot, who routes work to the bot that holds a skill. */
export function skillsOnlyHome(report: Pick<ConversionResult["report"], "bots">, bots: readonly BotLike[]): BotLike | undefined {
  return report.bots.length ? undefined : bots.find((bot) => bot.builtin === "chibi");
}

/** `grokbot:workflows/<slug>`, `hermes:skills/<slug>`, `cli-skills:.claude/skills/<slug>`:
 * where an installed skill came from. */
export const skillProvenance = (identity: Pick<ImportIdentity, "kind">, skill: { slug: string; sourcePath: string }) =>
  identity.kind === "grokbot" ? `grokbot:workflows/${skill.slug}`
    : identity.kind === "cli-skills" ? `cli-skills:${skill.sourcePath}`
      : `${identity.kind}:skills/${skill.slug}`;

/** `grokbot:<uuid>`, `hermes:<profile>`: the source bot an Atomic bot came from. */
export const sourceRefFor = (identity: Pick<ImportIdentity, "kind">, sourceId: string) => `${identity.kind}:${sourceId}`;

// ── the backup folder ──────────────────────────────────────────────────

export { checkBackupFolder, type FolderCheck } from "./grokbot.ts";

/** The conversion the in-app import uses: credentials as references, disabled
 * automations included (offered unticked), and plain schedules in the zone
 * Grok Bot ran them in (Eastern), whatever this computer's zone is. */
export function convertForApp(root: string, rules: ImportRules = appRules(), referencer?: SecretReferencer): ConversionResult {
  return convertHarness(readGrokBackup(root, { rules, vendorSkillFiles: true, handoffInventory: true }), {
    rules,
    includeDisabled: true,
    secrets: "reference",
    offerSkipped: true,
    ...(referencer ? { referencer } : {}),
  });
}

export function appRules(): ImportRules {
  return { ...DEFAULT_RULES };
}

// ── what already exists ────────────────────────────────────────────────

export type BotLike = Pick<BotRecord, "id" | "name" | "section" | "playbooks" | "installedPackage"> &
  Partial<Pick<BotRecord, "chiefOfStaff" | "soul" | "managedSections" | "mcpServers" | "builtin">>;

/** Everything the import writes through. The conversation history calls
 * (HistoryDeps) are used only when the person asks for history. */
export interface HarnessImportDeps extends HistoryDeps {
  bots(): BotLike[];
  /** Section names in use, for picking a fresh one. */
  sectionNames(): string[];
  createBot(
    profile: Partial<Pick<BotRecord, "name" | "title" | "description" | "soul" | "color" | "mascotExpression" | "mascotBody" | "modelSelection" | "section" | "tier" | "enginePin">>,
    opts: { seedMessages?: boolean },
  ): { id: string; name: string };
  patchBot(id: string, patch: Partial<BotRecord>): unknown;
  deleteBot(id: string): unknown;
  setChiefOfStaff(id: string): unknown;
  listSkills(botId: string): Array<{ name: string }>;
  installSkill(botId: string, source: string, files: Array<{ path: string; content: string }>): { name: string } | { error: string };
  removeSkill(botId: string, name: string): unknown;
  /** Switch an installed skill on; returns an error when its reviewed file no longer matches. */
  enableSkill(botId: string, name: string): { error: string } | { name: string };
  listRoutines(): Array<{ id: string; botId: string; name: string }>;
  createRoutine(input: RoutineInput): { id: string };
  removeRoutine(id: string): unknown;
  listRooms(): Array<{ id: string; name: string }>;
  /** A room of these bots; `responder` answers by default, else only @mentions do. */
  createRoom(input: { name: string; memberIds: string[]; section?: string; responder?: string }): { id: string };
  deleteRoom(id: string): unknown;
  listWebhooks(): Array<{ id: string; botId: string; name: string }>;
  /** A webhook trigger for an event-driven job, created switched off. */
  createWebhook(input: { name: string; prompt: string; botId: string; enabled: false }): { id: string };
  removeWebhook(id: string): unknown;
  defaultSelection(): Promise<ModelSelection>;
  /** Engines on this computer, for picking each bot's engine. Empty when the
   * workspace's models are managed elsewhere, which leaves defaultSelection. */
  engines(): Promise<EngineCandidate[]>;
  /** True when the bot has no such memory file yet (a seed-only MEMORY.md counts as none). */
  memoryIsEmpty(botId: string, path: string): boolean;
  writeMemory(botId: string, path: string, text: string): unknown;
  /** Undo a write: a topic file is removed, MEMORY.md is emptied. */
  removeMemory(botId: string, path: string): unknown;
  /** The MCP servers a bot without its own list reaches today (the enabled ones). */
  enabledMcpServers(): string[];
  /** Atomic's configured MCP servers, as stored. */
  mcpServers(): Record<string, unknown>;
  /** Add servers (each switched off) to Atomic's MCP config. */
  addMcpServers(servers: Record<string, StoredMcpServer>): unknown;
  removeMcpServers(names: string[]): unknown;
  /** An engine instance with this environment: an existing one that matches
   * on `identity`, else a new one. */
  ensureEngineInstance(spec: { driver: string; displayName: string; idBase: string; environment: Record<string, string>; identity: string[] }): Promise<{ instanceId: string; created: boolean }>;
  removeEngineInstance(instanceId: string): Promise<unknown>;
}

/** Heading of the section a merged Chief of Staff's Grok Bot persona sits under. */
export const MERGED_CHIEF_HEADING = "## From Grok Bot";
const mergedHeading = (identity: ImportIdentity) => `## From ${identity.label}`;

const mergedMarker = (sourceId: string, identity: ImportIdentity = GROKBOT_IDENTITY) =>
  `Brought over from ${identity.label}'s Chief of Staff (${sourceRefFor(identity, sourceId)}).`;

/** The workspace's own Chief of Staff with the name the Grok Bot one takes
 * (Chibi): the import merges into it instead of adding a second Chibi. That
 * is Atomic's built-in Chibi when the workspace has it; otherwise (an older
 * roster) only when exactly one such bot exists, else the import creates its own. */
export function mergeTarget(bots: readonly BotLike[], name: string, packageId = GROKBOT_PACKAGE_ID): BotLike | undefined {
  const builtin = bots.find((bot) => bot.builtin === "chibi");
  if (builtin) return builtin;
  const matches = bots.filter((bot) =>
    bot.chiefOfStaff && bot.installedPackage?.id !== packageId && bot.name.trim().toLowerCase() === name.trim().toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}

export const mergedChiefOf = (bots: readonly BotLike[], sourceId: string, identity: ImportIdentity = GROKBOT_IDENTITY) =>
  bots.find((bot) => bot.soul?.includes(mergedMarker(sourceId, identity)));

/** The source's Primary Bot merges into Chibi too (shared/primary-bot.ts):
 * its instructions sit under a heading with its old name, which is all of
 * its identity that is kept. */
const mergedPrimaryMarker = (sourceId: string, identity: ImportIdentity = GROKBOT_IDENTITY) =>
  `Brought over from ${identity.label}'s Primary Bot (${sourceRefFor(identity, sourceId)}).`;

export const mergedPrimaryOf = (bots: readonly BotLike[], sourceId: string, identity: ImportIdentity = GROKBOT_IDENTITY) =>
  bots.find((bot) => bot.soul?.includes(mergedPrimaryMarker(sourceId, identity)));

/** The existing bot a report bot was merged into by an earlier import:
 * its Chief of Staff or its Primary Bot, both into Chibi. */
export const mergedBotOf = (bots: readonly BotLike[], bot: { sourceId: string; chiefOfStaff: boolean; primaryBot?: true }, identity: ImportIdentity = GROKBOT_IDENTITY) =>
  bot.chiefOfStaff ? mergedChiefOf(bots, bot.sourceId, identity) : bot.primaryBot ? mergedPrimaryOf(bots, bot.sourceId, identity) : undefined;

/** Bots from an earlier import of this source, by `<kind>:<id>` source ref. */
export function existingBots(deps: Pick<HarnessImportDeps, "bots">, packageId = GROKBOT_PACKAGE_ID): Map<string, BotLike> {
  const out = new Map<string, BotLike>();
  for (const bot of deps.bots()) {
    const ref = bot.installedPackage?.id === packageId ? bot.installedPackage.sourceRef : undefined;
    if (ref && !out.has(ref)) out.set(ref, bot);
  }
  return out;
}

/** Any string that a scanner flags is replaced before it leaves the server. */
function safe(value: string): string {
  return scanText(value).length ? "(hidden)" : value;
}

const PLAIN_REASONS: Array<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^empty bot/, () => "Empty bot with no instructions"],
  [/^owner bot held back/, () => "Its bot was held back"],
  [/^owner bot not converted/, () => "Its bot was not converted"],
  [/^personal skill$/, () => "Personal skill"],
  [/^exact duplicate of (.+) \(merged\)$/, (m) => `Exact copy of ${m[1]}`],
  [/^unused group room$/, () => "Group rooms are not imported"],
  [/^no converted members$/, () => "Group rooms are not imported"],
  [/^vendor stock skill/, () => "Built-in Grok Bot skill; Atomic has its own"],
  [/^empty prompt$/, () => "No instructions"],
  [/^unsupported trigger type/, () => "Its trigger has no Atomic equivalent"],
  [/^cron schedule not accepted/, () => "Its schedule is not supported"],
  [/^SKILL\.md has no readable/, () => "Its SKILL.md has no description"],
  [/^folder name is not a valid skill name$/, () => "Its folder name is not a valid skill name"],
];

function plainReason(reason: string): string {
  for (const [pattern, text] of PLAIN_REASONS) {
    const match = pattern.exec(reason);
    if (match) return text(match);
  }
  return reason;
}

const FINDING_LABEL = (type: string) => (type === "untrusted-provenance" ? "made by another bot, not a person" : type.replace(/-/g, " "));

// ── preview ────────────────────────────────────────────────────────────

export interface PreviewBot {
  key: string;
  name: string;
  title: string;
  sourceName: string;
  chiefOfStaff: boolean;
  /** The engine this bot will get, or "" when none is ready. */
  engine: string;
  /** The existing Chief of Staff this bot merges into, instead of a new bot. */
  mergesInto: string | null;
  /** Why this bot starts unticked; null for everything ticked by default. */
  offered: string | null;
  engineId: string | null;
  /** The bot's Grok Bot notes and logs, as they will land in Atomic. */
  memory: { files: number; bytes: number };
  alreadyImported: boolean;
  secrets: number;
  personalDetails: boolean;
  /** The apps this bot used in Grok Bot, and how Atomic reaches each one. */
  apps: Array<{ slug: string; label: string; status: AppConnectionStatus }>;
  /** Source facts not carried over (channels to reconnect, approvals). */
  notes: string[];
}
export interface PreviewMcpServer {
  name: string;
  transport: "stdio" | "http" | "sse";
  /** Command line or URL with credentials masked. */
  target: string;
  /** `${ENV}` names that replaced credentials. */
  envVars: string[];
  bots: string[];
  enabledInSource: boolean;
  /** The name of the Atomic server it matches, when Atomic already has it. */
  alreadyAdded: string | null;
}
/** One app the fleet used: its Nexus connector and the bots that used it. */
export interface ImportApp {
  slug: string;
  label: string;
  connector: string | null;
  status: AppConnectionStatus;
  bots: string[];
}
export interface PreviewSkill {
  slug: string;
  /** Why this skill starts unticked; null for everything ticked by default. */
  offered: string | null;
  description: string;
  owners: string[];
  alreadyImported: boolean;
  secrets: number;
}
export interface PreviewRoutine {
  key: string;
  name: string;
  botKey: string;
  botName: string;
  kind: "routine" | "playbook";
  schedule: string;
  enabledInSource: boolean;
  untrusted: boolean;
  alreadyImported: boolean;
  secrets: number;
}
export interface PreviewRoom {
  key: string;
  name: string;
  members: string[];
  offered: string;
  alreadyImported: boolean;
}
export interface HarnessPreview {
  source: { kind: string; label: string; path: string };
  counts: { bots: number; skills: number; routines: number; playbooks: number; skipped: number; secrets: number; memoryBots: number; mcpServers: number };
  bots: PreviewBot[];
  skills: PreviewSkill[];
  routines: PreviewRoutine[];
  rooms: PreviewRoom[];
  apps: ImportApp[];
  /** Engines a bot can be moved to, best first. */
  engines: Array<{ id: string; label: string; paid: boolean }>;
  secrets: Array<{ kind: string; item: string; field: string; type: string; envVar: string; masked: string }>;
  personalDetails: Array<{ kind: string; item: string; field: string; findings: string[] }>;
  skipped: Array<{ kind: string; name: string; reason: string }>;
  limits: string[];
  mcpServers: PreviewMcpServer[];
}

function descriptionOf(result: ConversionResult, slug: string): string {
  const skillMd = result.skillFiles.find((skill) => skill.slug === slug)?.files[0]?.content ?? "";
  const parsed = parseSkillMd(skillMd);
  return "error" in parsed ? "" : parsed.description;
}

/** Which secret refs belong to which previewed item. Bots are keyed by their
 * source name, the name the converter saw. */
const refCount = (result: ConversionResult, kind: string, name: string) =>
  result.report.secretRefs.filter((ref) => ref.kind === kind && ref.name === name).length;

const memoryOf = (result: ConversionResult, key: string) => result.memory.find((entry) => entry.botKey === key)?.files ?? [];

/** SKILL.md with the skill's reference files appended as sections. Atomic
 * stores one reviewed SKILL.md per skill, so a reference file travels inside
 * it. Too large to fit, and the reference files stay behind. */
export function skillWithReferences(files: ReadonlyArray<{ file: string; content: string }>): { content: string; referencesLeft: string[] } | undefined {
  const [main, ...references] = files;
  if (!main) return undefined;
  if (!references.length) return { content: main.content, referencesLeft: [] };
  const appendix = references.map((file) => `\n## Reference file: ${file.file}\n\n${file.content.trim()}\n`).join("");
  const content = `${main.content.trimEnd()}\n\n---\n\nThis skill came with reference files, included below. Where the steps above say to read one, read its section here.\n${appendix}`;
  return Buffer.byteLength(content, "utf8") <= SKILL_FILE_MAX_BYTES
    ? { content, referencesLeft: [] }
    : { content: main.content, referencesLeft: references.map((file) => file.file) };
}

/** Each bot's tier (its job), by package key. */
export function importTiers(result: ConversionResult): Map<string, EngineIntent> {
  const soul = new Map(result.pkg.package.agents.map((agent) => [agent.key, agent.soul ?? ""]));
  return new Map(result.report.bots.map((bot) => [
    bot.key,
    engineIntent({ chiefOfStaff: bot.chiefOfStaff, name: bot.sourceName, title: bot.title, persona: soul.get(bot.key) ?? "" }),
  ]));
}

/** Bots named after an engine ("Codex", "Grok"), by package key, with that
 * engine. A Chief of Staff is left to the orchestrator's choice. */
export function harnessChoices(result: ConversionResult, candidates: readonly EngineCandidate[]): Map<string, EngineOption> {
  const out = new Map<string, EngineOption>();
  for (const bot of result.report.bots) {
    const option = bot.chiefOfStaff ? undefined : harnessOption(bot.sourceName, candidates);
    if (option) out.set(bot.key, option);
  }
  return out;
}

/** The option id of a bot's source engine (Hermes on its own profile). */
export const sourceEngineId = (key: string) => `source:${key}`;

/** The engine a bot ran on in its source, when that engine is installed
 * here. Its instance is found or created on apply. */
export function sourceEngineChoices(result: ConversionResult, candidates: readonly EngineCandidate[]): Map<string, EngineOption> {
  const out = new Map<string, EngineOption>();
  for (const bot of result.report.bots) {
    const engine = bot.sourceEngine;
    if (!engine || bot.chiefOfStaff) continue;
    const installed = candidates.find((candidate) => candidate.driverKind === engine.driverKind && candidate.snapshot.state === "available");
    if (!installed) continue;
    out.set(bot.key, {
      id: sourceEngineId(bot.key),
      label: engine.label,
      selection: { instanceId: "", model: engine.model },
      paid: false,
      delegates: installed.capabilities?.agentsMcp === true,
    });
  }
  return out;
}

/** Each bot's engine: the one it is named after, else the one it ran on in
 * its source, else the subscription-first choice for its job, by package key. */
export function engineChoices(result: ConversionResult, candidates: readonly EngineCandidate[]): Map<string, EngineOption | undefined> {
  const named = harnessChoices(result, candidates);
  const fromSource = sourceEngineChoices(result, candidates);
  const driverOf = (option: EngineOption | undefined) => candidates.find((candidate) => candidate.instanceId === option?.selection.instanceId)?.driverKind;
  const bots = new Map(result.report.bots.map((bot) => [bot.key, bot]));
  return new Map([...importTiers(result)].map(([key, tier]) => {
    const harness = named.get(key);
    const source = fromSource.get(key);
    const pick = harness && !(source && driverOf(harness) === bots.get(key)?.sourceEngine?.driverKind) ? harness : source ?? harness;
    return [key, pick ?? chooseEngine(tier, candidates)];
  }));
}

export function buildPreview(
  result: ConversionResult,
  root: string,
  deps: Pick<HarnessImportDeps, "bots" | "listSkills" | "listRoutines" | "listWebhooks" | "listRooms"> & Partial<Pick<HarnessImportDeps, "mcpServers">>,
  candidates: readonly EngineCandidate[] = [],
): HarnessPreview {
  const identity = importIdentity(result);
  const choices = engineChoices(result, candidates);
  const existing = existingBots(deps as HarnessImportDeps, identity.packageId);
  const report = result.report;
  const botsNow = deps.bots();
  const botIdByKey = new Map<string, string>();
  for (const bot of report.bots) {
    const found = existing.get(sourceRefFor(identity, bot.sourceId)) ?? mergedBotOf(botsNow, bot, identity);
    if (found) botIdByKey.set(bot.key, found.id);
  }
  const mergeInto = mergeTarget(botsNow, DEFAULT_RULES.orchestratorRename.name, identity.packageId);
  const routinesNow = deps.listRoutines();
  const webhooksNow = deps.listWebhooks();
  const botName = new Map(report.bots.map((bot) => [bot.key, bot.name]));
  const botApps = appsByBot(result);

  const bots: PreviewBot[] = report.bots.map((bot) => ({
    key: bot.key,
    name: safe(bot.name),
    title: safe(bot.title),
    sourceName: safe(bot.sourceName),
    chiefOfStaff: bot.chiefOfStaff,
    engine: choices.get(bot.key)?.label ?? "",
    engineId: choices.get(bot.key)?.id ?? null,
    mergesInto: (bot.chiefOfStaff || bot.primaryBot) && !botIdByKey.has(bot.key) && mergeInto ? safe(mergeInto.name) : null,
    offered: bot.offered ?? null,
    memory: {
      files: memoryOf(result, bot.key).length,
      bytes: memoryOf(result, bot.key).reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0),
    },
    alreadyImported: botIdByKey.has(bot.key),
    secrets: refCount(result, "bot", bot.sourceName) + refCount(result, "memory", bot.sourceName),
    personalDetails: report.personalDetails.some((item) => (item.kind === "bot" || item.kind === "memory") && item.name === bot.sourceName),
    apps: (botApps.get(bot.key) ?? []).map((app) => ({ slug: app.slug, label: app.label, status: app.status })),
    notes: (bot.notes ?? []).map(safe),
  }));

  const skillHome = skillsOnlyHome(report, botsNow);
  const skills: PreviewSkill[] = report.skills.map((skill) => {
    const targets = skillHome ? [skillHome.id] : skill.ownerKeys.map((key) => botIdByKey.get(key)).filter((id): id is string => Boolean(id));
    return {
      slug: skill.slug,
      offered: skill.offered ?? null,
      description: safe(descriptionOf(result, skill.slug)),
      owners: skillHome ? [safe(skillHome.name)] : skill.ownerKeys.map((key) => safe(botName.get(key) ?? key)),
      alreadyImported: targets.length > 0 && (skillHome || targets.length === skill.ownerKeys.length) &&
        targets.every((id) => deps.listSkills(id).some((installed) => installed.name === skill.slug)),
      secrets: refCount(result, "skill", skill.slug),
    };
  });

  const playbookBot = new Map<string, string>();
  for (const agent of result.pkg.package.agents) for (const key of agent.playbooks ?? []) playbookBot.set(key, agent.key);
  const routines: PreviewRoutine[] = report.routines.map((routine) => {
    const botId = botIdByKey.get(routine.botKey);
    const already = routine.convertedAs === "routine"
      ? Boolean(botId && routinesNow.some((candidate) => candidate.botId === botId && candidate.name === routine.name))
      : Boolean(botId && webhooksNow.some((webhook) => webhook.botId === botId && webhook.name === webhookName(routine.name)));
    return {
      key: routine.key,
      name: safe(routine.name),
      botKey: routine.botKey,
      botName: safe(routine.bot),
      kind: routine.convertedAs,
      schedule: safe(routine.schedule.replace(/`/g, "")),
      enabledInSource: routine.enabledInSource,
      untrusted: routine.flags.some((flag) => flag.startsWith("untrusted-provenance")),
      alreadyImported: already,
      secrets: refCount(result, "routine", routine.name),
    };
  });

  const skipped = [
    ...report.dropped.map((item) => ({ kind: item.kind, name: safe(item.name), reason: plainReason(item.reason) })),
    ...uniqueHeld(result).map((item) => ({
      kind: item.kind,
      name: item.name ? safe(item.name) : "(name hidden)",
      reason: `Held back: ${item.findings.map(FINDING_LABEL).join(", ")} in its ${item.field === "name" ? "name" : item.field}`,
    })),
  ];

  const configured = deps.mcpServers?.() ?? {};
  const mcpServers: PreviewMcpServer[] = report.mcpServers.map((server) => ({
    name: safe(server.name),
    transport: "url" in server.spec ? server.spec.type : "stdio",
    target: safe(maskedMcpTarget(server.spec)),
    envVars: report.secretRefs.filter((ref) => ref.kind === "mcp-server" && ref.name === server.name).map((ref) => ref.envVar),
    bots: server.botKeys.map((key) => safe(botName.get(key) ?? key)),
    enabledInSource: server.enabledInSource,
    alreadyAdded: mcpAlreadyAdded(server.name, server.spec, configured),
  }));

  const secrets = report.secretRefs.map((ref) => ({
    kind: ref.kind,
    item: safe(ref.kind === "bot" || ref.kind === "memory" ? report.bots.find((bot) => bot.sourceName === ref.name)?.name ?? ref.name : ref.name),
    field: ref.field,
    type: ref.type,
    envVar: ref.envVar,
    masked: maskedHint(ref.type, ref.envVar),
  }));

  return {
    source: { kind: identity.kind, label: identity.label, path: root },
    counts: {
      bots: bots.length,
      skills: skills.length,
      routines: routines.filter((routine) => routine.kind === "routine").length,
      playbooks: routines.filter((routine) => routine.kind === "playbook").length,
      skipped: skipped.length,
      secrets: new Set(secrets.map((secret) => secret.envVar)).size,
      memoryBots: bots.filter((bot) => bot.memory.files > 0).length,
      mcpServers: mcpServers.length,
    },
    bots,
    skills,
    routines,
    rooms: report.rooms.map((room) => ({
      key: room.key,
      name: safe(room.name),
      members: room.memberKeys.map((key) => safe(botName.get(key) ?? key)),
      offered: room.offered,
      alreadyImported: deps.listRooms().some((existingRoom) => existingRoom.name === room.name),
    })),
    apps: appList(botApps, report.bots.map((bot) => bot.key), (key) => safe(botName.get(key) ?? key)),
    engines: engineOptions(candidates).map((option) => ({ id: option.id, label: option.label, paid: option.paid })),
    secrets,
    personalDetails: report.personalDetails.map((item) => ({
      kind: item.kind,
      item: safe(item.kind === "bot" || item.kind === "memory" ? report.bots.find((bot) => bot.sourceName === item.name)?.name ?? item.name : item.name),
      field: item.field,
      findings: item.findings,
    })),
    skipped,
    // The in-app import installs every chosen skill, so the team-file cap does not apply.
    limits: [...report.limits.filter((limit) => !limit.startsWith("Team files carry at most")), ...report.notes].map(safe),
    mcpServers,
  };
}

/** The Atomic server a source server already is: same name, or same URL or command. */
export function mcpAlreadyAdded(name: string, spec: ConversionResult["report"]["mcpServers"][number]["spec"], configured: Record<string, unknown>): string | null {
  if (Object.hasOwn(configured, name)) return name;
  const target = mcpTargetKey(spec);
  for (const [existing, raw] of Object.entries(configured)) {
    const parsed = parseStoredMcpServer(existing, raw);
    if (parsed.ok && mcpTargetKey(parsed.server) === target) return existing;
  }
  return null;
}

/** A source server under a free, valid Atomic name, through the same rules
 * as the MCP form. It lands switched off. */
function storedMcpServer(
  sourceName: string,
  spec: ConversionResult["report"]["mcpServers"][number]["spec"],
  taken: readonly string[],
): { name: string; server: StoredMcpServer } | { error: string } {
  const base = slugMcpName(sourceName) || "mcp-server";
  let name = mcpServerNameError(base) ? slugMcpName(`mcp-${base}`) || "mcp-server" : base;
  for (let index = 2; taken.includes(name) || mcpServerNameError(name); index += 1) {
    if (index > 99) return { error: "No free name for it in Atomic" };
    const suffix = `-${index}`;
    name = `${base.slice(0, 32 - suffix.length)}${suffix}`;
  }
  const parsed = parseMcpServerMutation(name, "url" in spec
    ? { type: spec.type, url: spec.url, headers: spec.headers }
    : { command: spec.command, args: spec.args, env: spec.env });
  return parsed.ok ? { name, server: parsed.server } : { error: parsed.error };
}

/** Every app the given bots used, once, with the bots that used it. */
function appList(botApps: Map<string, BotApp[]>, keys: readonly string[], name: (key: string) => string): ImportApp[] {
  const apps = new Map<string, ImportApp>();
  for (const key of keys) {
    for (const app of botApps.get(key) ?? []) {
      const entry = apps.get(app.slug) ?? { slug: app.slug, label: app.label, connector: app.connector, status: app.status, bots: [] };
      if (!entry.bots.includes(name(key))) entry.bots.push(name(key));
      apps.set(app.slug, entry);
    }
  }
  return [...apps.values()];
}

function uniqueHeld(result: ConversionResult) {
  const seen = new Map<string, ConversionResult["report"]["heldBack"][number]>();
  for (const item of result.report.heldBack) {
    const key = `${item.kind}\0${item.path}`;
    const prior = seen.get(key);
    if (prior) prior.findings = [...new Set([...prior.findings, ...item.findings])];
    else seen.set(key, { ...item, findings: [...item.findings] });
  }
  return [...seen.values()];
}

// ── apply ──────────────────────────────────────────────────────────────

export interface HarnessSelection {
  bots: string[];
  skills: string[];
  routines: string[];
  rooms?: string[];
  /** Bot key to engine option id, where the person changed the suggestion. */
  engines?: Record<string, string>;
  /** Bring each selected bot's Grok Bot memory. On unless turned off. */
  memory?: boolean;
  /** Switch imported skills on, as they were in Grok Bot. Off unless asked. */
  skillsOn?: boolean;
  /** Bring each imported bot's Grok Bot conversations, archived. Off unless asked. */
  history?: boolean;
  /** Source MCP server names to add to Atomic, switched off. */
  mcpServers?: string[];
}

export type SelectionCheck = { ok: true; selection: HarnessSelection } | { ok: false; error: string };

const MAX_SELECTED = 500;

/** Shape only; whether each key exists is checked against the fresh preview. */
export function parseSelection(body: unknown): SelectionCheck {
  const value = (body && typeof body === "object" ? (body as Record<string, unknown>).selection : undefined) as Record<string, unknown> | undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "Choose what to import." };
  const list = (field: string): string[] | null => {
    const raw = value[field] ?? [];
    if (!Array.isArray(raw) || raw.length > MAX_SELECTED || raw.some((item) => typeof item !== "string" || item.length > 200)) return null;
    return [...new Set(raw as string[])];
  };
  const bots = list("bots");
  const skills = list("skills");
  const routines = list("routines");
  const rooms = list("rooms");
  const mcpServers = list("mcpServers");
  if (!bots || !skills || !routines || !rooms || !mcpServers) return { ok: false, error: "The selection must list bot, skill and routine keys." };
  if (value.history !== undefined && typeof value.history !== "boolean") return { ok: false, error: "history must be true or false." };
  // History alone is a valid import: it fills in bots brought over earlier.
  if (!bots.length && !skills.length && !routines.length && !rooms.length && !mcpServers.length && value.history !== true) {
    return { ok: false, error: "Choose at least one item to import." };
  }
  const rawEngines = value.engines ?? {};
  if (!rawEngines || typeof rawEngines !== "object" || Array.isArray(rawEngines)) return { ok: false, error: "Engine choices must map bot keys to engines." };
  const engineEntries = Object.entries(rawEngines as Record<string, unknown>);
  if (engineEntries.length > MAX_SELECTED || engineEntries.some(([key, id]) => key.length > 200 || typeof id !== "string" || id.length > 400)) {
    return { ok: false, error: "Engine choices must map bot keys to engines." };
  }
  const engines = Object.fromEntries(engineEntries) as Record<string, string>;
  if (value.memory !== undefined && typeof value.memory !== "boolean") return { ok: false, error: "memory must be true or false." };
  if (value.skillsOn !== undefined && typeof value.skillsOn !== "boolean") return { ok: false, error: "skillsOn must be true or false." };
  return {
    ok: true,
    selection: {
      bots,
      skills,
      routines,
      ...(rooms.length ? { rooms } : {}),
      ...(mcpServers.length ? { mcpServers } : {}),
      ...(engineEntries.length ? { engines } : {}),
      ...(value.memory === false ? { memory: false } : {}),
      ...(value.skillsOn === true ? { skillsOn: true } : {}),
      ...(value.history === true ? { history: true } : {}),
    },
  };
}

export interface HarnessApplyResult {
  section: string | null;
  /** The existing Chief of Staff the Grok Bot one was merged into. */
  mergedChief: string | null;
  /** Chibi, when the source's Primary Bot was merged into it. */
  mergedPrimary?: string | null;
  created: { bots: Array<{ id: string; name: string }>; skills: number; routines: number; playbooks: number; memoryFiles: number; rooms: number; mcpServers: string[] };
  /** Bots and routines this call created or changed, for the client's store. */
  touched: { botIds: string[]; routineIds: string[] };
  alreadyImported: { bots: string[]; skills: number; routines: number; playbooks: number; memoryFiles: number; rooms: number; mcpServers: string[] };
  skipped: Array<{ kind: string; name: string; reason: string }>;
  /** The apps the imported bots used, and how to connect each one in Nexus. */
  apps: ImportApp[];
  needsAttention: {
    envVars: Array<{ envVar: string; type: string; usedBy: string[] }>;
    personalDetails: string[];
    pausedRoutines: number;
    skillsOff: number;
    playbookTriggers: string[];
    engines: Array<{ bot: string; engine: string }>;
    untrustedRoutines: string[];
    /** Source facts not carried over: channels to reconnect, approval settings. */
    notes: string[];
  };
}

export class SelectionMismatch extends Error {}

export async function applyImport(result: ConversionResult, selection: HarnessSelection, deps: HarnessImportDeps): Promise<HarnessApplyResult> {
  const pkg = result.pkg.package;
  const report = result.report;
  const reportBot = new Map(report.bots.map((bot) => [bot.key, bot]));
  const reportRoutine = new Map(report.routines.map((routine) => [routine.key, routine]));
  const reportSkill = new Map(report.skills.map((skill) => [skill.slug, skill]));
  const reportRoom = new Map(report.rooms.map((room) => [room.key, room]));
  const reportServer = new Map(report.mcpServers.map((server) => [server.name, server]));
  const identity = importIdentity(result);
  const unknown = [
    ...(selection.mcpServers ?? []).filter((name) => !reportServer.has(name)),
    ...(selection.rooms ?? []).filter((key) => !reportRoom.has(key)),
    ...selection.bots.filter((key) => !reportBot.has(key)),
    ...selection.routines.filter((key) => !reportRoutine.has(key)),
    ...selection.skills.filter((slug) => !reportSkill.has(slug)),
  ];
  if (unknown.length) throw new SelectionMismatch("The backup changed since the preview. Preview it again, then import.");
  const candidates = await deps.engines();
  const options = new Map(engineOptions(candidates).map((option) => [option.id, option]));
  const choices = engineChoices(result, candidates);
  const fromSource = sourceEngineChoices(result, candidates);
  const tiers = importTiers(result);
  // An engine the person picked in the preview, or the one a bot is named
  // after, is pinned; the rest follow their tier's ladder, starting from the
  // subscription-first choice.
  const pinned = new Set([...harnessChoices(result, candidates).keys(), ...fromSource.keys(), ...Object.keys(selection.engines ?? {})]);
  for (const [key, id] of Object.entries(selection.engines ?? {})) {
    if (!reportBot.has(key)) throw new SelectionMismatch("The backup changed since the preview. Preview it again, then import.");
    const option = id === sourceEngineId(key) ? fromSource.get(key) : options.get(id);
    if (!option) throw new SelectionMismatch("An engine you chose is no longer ready. Preview again, then import.");
    choices.set(key, option);
  }

  const selectedBots = new Set(selection.bots);
  const selectedRoutines = new Set(selection.routines);
  const existing = existingBots(deps, identity.packageId);
  const skillFiles = new Map(result.skillFiles.map((skill) => [skill.slug, skill.files]));

  // Defense in depth: nothing that is written may still carry a credential.
  const written: string[] = [];
  for (const agent of pkg.agents) if (selectedBots.has(agent.key)) written.push(agent.name, agent.title ?? "", agent.description ?? "", agent.soul ?? "");
  for (const routine of pkg.routines ?? []) if (selectedRoutines.has(routine.key)) written.push(routine.name, routine.prompt);
  for (const playbook of pkg.playbooks ?? []) if (selectedRoutines.has(playbook.key)) written.push(playbook.name, playbook.instructions, playbook.summary);
  for (const slug of selection.skills) written.push(...(skillFiles.get(slug) ?? []).map((file) => file.content));
  const withMemory = selection.memory !== false;
  if (withMemory) for (const key of selectedBots) written.push(...memoryOf(result, key).map((file) => file.content));
  if (written.some((text) => scanText(text).some(isSecretFinding))) {
    throw new Error("Import stopped: a credential could not be replaced with an environment variable reference.");
  }

  const out: HarnessApplyResult = {
    section: null,
    mergedChief: null,
    created: { bots: [], skills: 0, routines: 0, playbooks: 0, memoryFiles: 0, rooms: 0, mcpServers: [] },
    touched: { botIds: [], routineIds: [] },
    alreadyImported: { bots: [], skills: 0, routines: 0, playbooks: 0, memoryFiles: 0, rooms: 0, mcpServers: [] },
    skipped: [],
    apps: [],
    needsAttention: { envVars: [], personalDetails: [], pausedRoutines: 0, skillsOff: 0, playbookTriggers: [], engines: [], untrustedRoutines: [], notes: [] },
  };

  // key -> the Atomic bot that stands for it, new or from an earlier import
  const targets = new Map<string, { id: string; name: string; created: boolean; playbooks: string[] }>();
  const botsNow = deps.bots();
  for (const bot of report.bots) {
    const found = existing.get(sourceRefFor(identity, bot.sourceId)) ?? mergedBotOf(botsNow, bot, identity);
    if (found) targets.set(bot.key, { id: found.id, name: found.name, created: false, playbooks: (found.playbooks ?? []).map((p) => p.key) });
  }
  // A Chief of Staff that is new to this workspace merges into the existing Chibi.
  const chiefKey = pkg.chiefOfStaff;
  const chiefReport = chiefKey ? reportBot.get(chiefKey) : undefined;
  const mergeInto = chiefKey && chiefReport && selectedBots.has(chiefKey) && !targets.has(chiefKey)
    ? mergeTarget(botsNow, DEFAULT_RULES.orchestratorRename.name, identity.packageId)
    : undefined;
  if (chiefKey && mergeInto) targets.set(chiefKey, { id: mergeInto.id, name: mergeInto.name, created: false, playbooks: [] });
  // The source's Primary Bot merges into Chibi as well: Chibi is the only
  // Primary Bot, so the old one's name and look are dropped.
  const primaryReport = report.bots.find((bot) => bot.primaryBot && selectedBots.has(bot.key) && !targets.has(bot.key));
  const primaryInto = primaryReport ? botsNow.find((bot) => bot.builtin === "chibi") : undefined;
  if (primaryReport && primaryInto) targets.set(primaryReport.key, { id: primaryInto.id, name: primaryInto.name, created: false, playbooks: [] });
  const mergedKeys = new Set([...(chiefKey && mergeInto ? [chiefKey] : []), ...(primaryReport && primaryInto ? [primaryReport.key] : [])]);

  const createdBots: string[] = [];
  const touchedBots = new Set<string>();
  const createdRoutines: string[] = [];
  const installedOnExisting: Array<{ botId: string; name: string }> = [];
  const memoryOnExisting: Array<{ botId: string; path: string }> = [];
  const createdWebhooks: string[] = [];
  const createdRooms: string[] = [];
  let mergedBefore: { id: string; soul: string; managedSections: string[] | undefined } | null = null;
  const mcpBefore: Array<{ id: string; mcpServers: string[] | undefined }> = [];
  const enabledMcp = deps.enabledMcpServers();
  const addedServers: string[] = [];
  const createdInstances: string[] = [];
  /** Atomic MCP server names each bot key had in its source. */
  const serversByBot = new Map<string, string[]>();
  let skillsSwitchedOn = 0;
  try {
    // MCP servers first, switched off, so the bots that used them can list them.
    const configured = { ...deps.mcpServers() };
    const toAdd: Record<string, StoredMcpServer> = {};
    for (const name of selection.mcpServers ?? []) {
      const server = reportServer.get(name)!;
      const owners = server.botKeys.filter((key) => selectedBots.has(key));
      const already = mcpAlreadyAdded(server.name, server.spec, configured);
      let atomicName = already;
      if (already) out.alreadyImported.mcpServers.push(safe(already));
      else {
        const stored = storedMcpServer(server.name, server.spec, Object.keys(configured));
        if ("error" in stored) {
          out.skipped.push({ kind: "mcp-server", name: safe(server.name), reason: stored.error });
          continue;
        }
        toAdd[stored.name] = stored.server;
        configured[stored.name] = stored.server;
        atomicName = stored.name;
        out.created.mcpServers.push(safe(stored.name));
      }
      for (const key of owners) serversByBot.set(key, [...(serversByBot.get(key) ?? []), atomicName!]);
    }
    if (Object.keys(toAdd).length) {
      await deps.addMcpServers(toAdd);
      addedServers.push(...Object.keys(toAdd));
    }

    const toCreate = pkg.agents.filter((agent) => selectedBots.has(agent.key) && !targets.has(agent.key));
    for (const agent of pkg.agents) {
      if (selectedBots.has(agent.key) && targets.has(agent.key) && !mergedKeys.has(agent.key)) {
        out.alreadyImported.bots.push(targets.get(agent.key)!.name);
      }
    }
    if (toCreate.length) {
      const earlier = [...existing.values()].find((bot) => bot.section?.trim())?.section;
      const taken = new Set(deps.sectionNames().filter((name) => name.trim()).map((name) => name.trim().toLowerCase()));
      const section = earlier ?? takeImportName(pkg.name, taken, 60);
      out.section = section;
      const fallback = await deps.defaultSelection();
      const takenNames = new Set(deps.bots().map((bot) => bot.name.trim().toLowerCase()));
      for (const agent of toCreate) {
        const bot = reportBot.get(agent.key)!;
        const engine = choices.get(agent.key);
        let modelSelection = engine?.selection ?? fallback;
        if (engine?.id === sourceEngineId(agent.key) && bot.sourceEngine) {
          const instance = await deps.ensureEngineInstance({
            driver: bot.sourceEngine.driverKind,
            displayName: bot.sourceEngine.label,
            idBase: bot.sourceEngine.instanceIdBase,
            environment: bot.sourceEngine.environment,
            identity: bot.sourceEngine.identity,
          });
          if (instance.created) createdInstances.push(instance.instanceId);
          modelSelection = { instanceId: instance.instanceId, model: bot.sourceEngine.model };
        }
        const created = deps.createBot(
          { ...importedMemberProfile(packageAgentAsMember(agent), takenNames), modelSelection, section,
            tier: tiers.get(agent.key), enginePin: pinned.has(agent.key) },
          { seedMessages: false },
        );
        createdBots.push(created.id);
        deps.patchBot(created.id, {
          mcpServers: [...new Set([...importedBotMcpServers(undefined, enabledMcp), ...(serversByBot.get(agent.key) ?? [])])],
          installedPackage: {
            id: identity.packageId,
            name: pkg.name,
            release: pkg.release,
            requiredApps: pkg.requirements.apps.map((app) => ({ ...app })),
            sourceRef: sourceRefFor(identity, bot.sourceId),
          },
        });
        targets.set(agent.key, { id: created.id, name: created.name, created: true, playbooks: [] });
        out.created.bots.push({ id: created.id, name: created.name });
        // Only a bot without a subscription engine needs a person to look.
        if (!engine || engine.paid) out.needsAttention.engines.push({ bot: created.name, engine: engine?.label ?? "" });
      }
      const chief = pkg.chiefOfStaff ? targets.get(pkg.chiefOfStaff) : undefined;
      if (chief?.created) deps.setChiefOfStaff(chief.id);
    }

    // The merged Chief keeps its own team, instructions and engine, gains the
    // Grok Bot persona as a section, and may coordinate the imported team.
    if (chiefKey && chiefReport && mergeInto) {
      const agent = pkg.agents.find((candidate) => candidate.key === chiefKey)!;
      const before = mergeInto.soul ?? "";
      const fleet = out.section ?? [...existing.values()].find((bot) => bot.section?.trim())?.section;
      const managed = [...(mergeInto.managedSections ?? [])];
      if (fleet && fleet.trim() !== (mergeInto.section ?? "").trim() && !managed.includes(fleet)) managed.push(fleet);
      mergedBefore = { id: mergeInto.id, soul: before, managedSections: mergeInto.managedSections };
      deps.patchBot(mergeInto.id, {
        soul: `${before.trimEnd()}${before.trim() ? "\n\n" : ""}${mergedHeading(identity)}\n\n${mergedMarker(chiefReport.sourceId, identity)}\n\n${agent.soul ?? ""}`.trimEnd(),
        managedSections: managed,
      });
      touchedBots.add(mergeInto.id);
      out.mergedChief = mergeInto.name;
    }

    if (primaryReport && primaryInto) {
      const agent = pkg.agents.find((candidate) => candidate.key === primaryReport.key)!;
      const current = deps.bots().find((bot) => bot.id === primaryInto.id);
      const before = current?.soul ?? "";
      mergedBefore ??= { id: primaryInto.id, soul: before, managedSections: current?.managedSections };
      deps.patchBot(primaryInto.id, {
        soul: `${before.trimEnd()}${before.trim() ? "\n\n" : ""}## From ${safe(primaryReport.sourceName)}\n\n${mergedPrimaryMarker(primaryReport.sourceId, identity)}\n\n${agent.soul ?? ""}`.trimEnd(),
      });
      touchedBots.add(primaryInto.id);
      out.mergedPrimary = primaryInto.name;
    }

    // Apps are reached through Nexus, so every imported bot gets an explicit
    // list with Mochii and Nexus: a server added later does not reach it.
    for (const key of selectedBots) {
      const target = targets.get(key);
      if (!target || target.created) continue;
      const bot = botsNow.find((candidate) => candidate.id === target.id);
      const next = [...new Set([...importedBotMcpServers(bot?.mcpServers, enabledMcp), ...(serversByBot.get(key) ?? [])])];
      if (bot?.mcpServers && next.length === bot.mcpServers.length) continue;
      mcpBefore.push({ id: target.id, mcpServers: bot?.mcpServers });
      deps.patchBot(target.id, { mcpServers: next });
      touchedBots.add(target.id);
    }

    // Event-triggered jobs (Slack in Grok Bot) become webhook triggers,
    // switched off: the bot runs the job with the event that arrives.
    const webhooksNow = deps.listWebhooks();
    for (const playbook of pkg.playbooks ?? []) {
      if (!selectedRoutines.has(playbook.key)) continue;
      const routine = reportRoutine.get(playbook.key)!;
      const target = targets.get(routine.botKey);
      if (!target) {
        out.skipped.push({ kind: "playbook", name: safe(playbook.name), reason: "Its bot was not selected" });
        continue;
      }
      const name = webhookName(playbook.name);
      if (webhooksNow.some((webhook) => webhook.botId === target.id && webhook.name === name)) {
        out.alreadyImported.playbooks++;
        continue;
      }
      const trigger = playbook.triggers.join(", ");
      const created = deps.createWebhook({
        name,
        prompt: `${playbook.instructions}\n\nIn ${identity.label} this job ran on: ${trigger}. The event that triggered this run follows.`.slice(0, 20_000),
        botId: target.id,
        enabled: false,
      });
      createdWebhooks.push(created.id);
      out.created.playbooks++;
      out.needsAttention.playbookTriggers.push(safe(`${name} (${target.name}): ${trigger}`));
    }

    // Skills install switched off, the way every imported skill does.
    const skillHome = skillsOnlyHome(report, botsNow);
    for (const slug of selection.skills) {
      const skill = reportSkill.get(slug)!;
      const owners = skillHome
        ? [{ id: skillHome.id, name: skillHome.name, created: false }]
        : skill.ownerKeys.map((key) => targets.get(key)).filter((target): target is NonNullable<typeof target> => Boolean(target));
      if (!owners.length) {
        out.skipped.push({ kind: "skill", name: slug, reason: "None of the bots that use it were selected" });
        continue;
      }
      const bundled = skillWithReferences(skillFiles.get(slug) ?? []);
      if (!bundled?.content) {
        out.skipped.push({ kind: "skill", name: slug, reason: "Its SKILL.md could not be read" });
        continue;
      }
      const content = bundled.content;
      if (bundled.referencesLeft.length) {
        out.skipped.push({ kind: "skill", name: `${slug}: ${bundled.referencesLeft.join(", ")}`, reason: "Reference files too large to include with the skill" });
      }
      for (const owner of owners) {
        if (deps.listSkills(owner.id).some((installed) => installed.name === slug)) {
          out.alreadyImported.skills++;
          continue;
        }
        const installed = deps.installSkill(owner.id, skillProvenance(identity, skill), [{ path: "SKILL.md", content }]);
        if ("error" in installed) {
          out.skipped.push({ kind: "skill", name: slug, reason: `Could not be added to ${owner.name}: ${installed.error}` });
          continue;
        }
        if (!owner.created) installedOnExisting.push({ botId: owner.id, name: slug });
        touchedBots.add(owner.id);
        out.created.skills++;
        if (selection.skillsOn) {
          const enabled = deps.enableSkill(owner.id, slug);
          if ("error" in enabled) {
            out.skipped.push({ kind: "skill", name: slug, reason: `Could not be switched on for ${owner.name}` });
          } else {
            skillsSwitchedOn++;
          }
        }
      }
    }

    // Routines are created paused. Nothing runs until a person enables it.
    const current = deps.listRoutines();
    for (const routine of pkg.routines ?? []) {
      if (!selectedRoutines.has(routine.key)) continue;
      const target = targets.get(routine.agent);
      if (!target) {
        out.skipped.push({ kind: "routine", name: safe(routine.name), reason: "Its bot was not selected" });
        continue;
      }
      if (current.some((candidate) => candidate.botId === target.id && candidate.name === routine.name)) {
        out.alreadyImported.routines++;
        continue;
      }
      const created = deps.createRoutine({
        name: routine.name,
        prompt: routine.prompt,
        botId: target.id,
        runOn: routine.runOn,
        enabled: false,
        schedule: routine.schedule,
        durationMinutes: routine.durationMinutes,
        ...(routine.timeoutMinutes === undefined ? {} : { timeoutMinutes: routine.timeoutMinutes }),
        ...(routine.overlap ? { overlap: routine.overlap } : {}),
      });
      createdRoutines.push(created.id);
      out.created.routines++;
      if (reportRoutine.get(routine.key)?.flags.some((flag) => flag.startsWith("untrusted-provenance"))) {
        out.needsAttention.untrustedRoutines.push(safe(`${routine.name} (${target.name})`));
      }
    }

    // Memory: each selected bot's notes and logs, never over a file it already has.
    if (withMemory) {
      for (const key of selection.bots) {
        const target = targets.get(key);
        if (!target) continue;
        for (const file of memoryOf(result, key)) {
          if (!deps.memoryIsEmpty(target.id, file.path)) {
            out.alreadyImported.memoryFiles++;
            continue;
          }
          deps.writeMemory(target.id, file.path, file.content);
          if (!target.created) memoryOnExisting.push({ botId: target.id, path: file.path });
          touchedBots.add(target.id);
          out.created.memoryFiles++;
        }
      }
    }

    // Rooms: the members this import knows, the Chief answering by default.
    const roomsNow = deps.listRooms();
    for (const key of selection.rooms ?? []) {
      const room = reportRoom.get(key)!;
      if (roomsNow.some((existingRoom) => existingRoom.name === room.name)) {
        out.alreadyImported.rooms++;
        continue;
      }
      const members = room.memberKeys.map((member) => targets.get(member)).filter((target): target is NonNullable<typeof target> => Boolean(target));
      if (members.length < 2) {
        out.skipped.push({ kind: "room", name: safe(room.name), reason: "Fewer than two of its bots are in Atomic" });
        continue;
      }
      const chief = chiefKey ? targets.get(chiefKey) : undefined;
      const created = deps.createRoom({
        name: room.name,
        memberIds: members.map((member) => member.id),
        ...(out.section ? { section: out.section } : {}),
        ...(chief && members.some((member) => member.id === chief.id) ? { responder: chief.id } : {}),
      });
      createdRooms.push(created.id);
      out.created.rooms++;
    }
  } catch (error) {
    for (const bot of mcpBefore) deps.patchBot(bot.id, { mcpServers: bot.mcpServers });
    if (mergedBefore) deps.patchBot(mergedBefore.id, { soul: mergedBefore.soul, managedSections: mergedBefore.managedSections });
    for (const file of memoryOnExisting) deps.removeMemory(file.botId, file.path);
    for (const id of createdWebhooks) deps.removeWebhook(id);
    for (const id of createdRooms) deps.deleteRoom(id);
    for (const id of createdRoutines) deps.removeRoutine(id);
    for (const skill of installedOnExisting) deps.removeSkill(skill.botId, skill.name);
    for (const id of createdBots) deps.deleteBot(id);
    if (addedServers.length) await deps.removeMcpServers(addedServers);
    for (const id of createdInstances) await deps.removeEngineInstance(id);
    throw error;
  }

  out.touched = { botIds: [...new Set([...createdBots, ...touchedBots])], routineIds: createdRoutines };
  out.needsAttention.pausedRoutines = out.created.routines;
  const importedKeys = selection.bots.filter((key) => targets.has(key));
  out.apps = appList(appsByBot(result), importedKeys, (key) => safe(targets.get(key)!.name));
  out.needsAttention.skillsOff = out.created.skills - skillsSwitchedOn;

  // Env vars and personal details, for the items this import touched.
  const imported = (kind: string, name: string) => {
    if (kind === "bot") return report.bots.some((bot) => bot.sourceName === name && selectedBots.has(bot.key) && targets.has(bot.key));
    if (kind === "routine") return report.routines.some((routine) => routine.name === name && selectedRoutines.has(routine.key) && targets.has(routine.botKey));
    if (kind === "memory") return withMemory && report.bots.some((bot) => bot.sourceName === name && selectedBots.has(bot.key) && targets.has(bot.key));
    if (kind === "mcp-server") return (selection.mcpServers ?? []).includes(name);
    return selection.skills.includes(name);
  };
  const display = (kind: string, name: string) =>
    safe(kind === "bot" || kind === "memory" ? report.bots.find((bot) => bot.sourceName === name)?.name ?? name : name);
  const vars = new Map<string, { envVar: string; type: string; usedBy: Set<string> }>();
  for (const ref of report.secretRefs) {
    if (!imported(ref.kind, ref.name)) continue;
    const entry = vars.get(ref.envVar) ?? { envVar: ref.envVar, type: ref.type, usedBy: new Set<string>() };
    entry.usedBy.add(display(ref.kind, ref.name));
    vars.set(ref.envVar, entry);
  }
  out.needsAttention.envVars = [...vars.values()]
    .map((entry) => ({ envVar: entry.envVar, type: entry.type, usedBy: [...entry.usedBy] }))
    .sort((a, b) => a.envVar.localeCompare(b.envVar));
  out.needsAttention.notes = [...new Set([
    ...report.bots.filter((bot) => selectedBots.has(bot.key) && targets.has(bot.key))
      .flatMap((bot) => (bot.notes ?? []).map((note) => `${targets.get(bot.key)!.name}: ${note}`)),
    ...report.notes,
  ].map(safe))];
  out.needsAttention.personalDetails = [...new Set(
    report.personalDetails.filter((item) => imported(item.kind, item.name)).map((item) => display(item.kind, item.name)),
  )];
  return out;
}
