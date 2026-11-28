// The Private Bot's rules (docs/chibitek/team-room-and-personal-bot.md,
// section 1; shared/personal-bot.ts). Pure, so every rule is unit tested
// without a server; server/index.ts wires them into each engine-selection
// point, the roster and the routes.
//
//   1. Personal accounts are optional; prefer them, then company compute.
//      Company Mezcal requires explicit turn-scoped confirmation.
//   2. The Company / Personal tag on an AI account is a name for who owns
//      it, not an access wall (Erick, 2026-10-24): company bots may run on
//      Personal accounts too, and the Private Bot on any subscription.
//   3. Local models remain opt-in.
//   4. It has no company connections; company bots never see personal ones.
//   5. No delegation either way, and it is not on anyone's roster, except
//      the link with Chibi (Erick, 2026-10-09): while the person's "Let my
//      Private Bot and Chibi talk" is on (the default) and MDM
//      PrivateBotChibiLink is not `disabled`, the Private Bot and Chibi (and
//      only Chibi) may message each other and hand each other work. It
//      orchestrates like Chibi, through Chibi: Chibi routes to company bots.
//   6. MDM `PersonalBot: disabled`: it can't be created, and an existing one
//      is hidden, never deleted.
//   7. It never spawns bots, sets up teams or makes rooms
//      (privateBotInternalRefusal), whatever its prompt or tools say.
//
// The owner tag is stored apart from the accounts themselves (config.json
// `personal.engineOwners`): tagging an account never touches how its
// credentials are stored.
import type { Billing } from "../shared/provider-accounts.ts";
import { readFileSync } from "node:fs";

import { readManagedPreferences, parseManagedPreferences, type ManagedPreferences } from "../electron/managed-prefs.mjs";
import { CHIEF_OF_STAFF_BUILTIN } from "../shared/chief-of-staff.ts";
import { isPrimaryBot } from "../shared/primary-bot.ts";
import { appleAccountRecord, type AppleAccountRecord } from "./apple-data.ts";
import { DRIVER_BILLING } from "../shared/provider-accounts.ts";
import {
  PERSONAL_BOT_REFUSALS, isEngineOwner, isPersonalBot, personalBotNameError,
  type EngineOwner, type PersonalBotPolicy, type PersonalConnections,
} from "../shared/personal-bot.ts";
import { isSubscriptionBot } from "../shared/subscription-bots.ts";

// ── config.json `personal` ───────────────────────────────────────────────

/** What config.json keeps under `personal`. Read leniently: a hand-edited
 * file degrades to defaults, never to a refused config. */
export interface PersonalConfig {
  /** Each engine instance's owner. An instance with no entry is the
   * company's (the migration writes every existing one as company). */
  engineOwners: Record<string, EngineOwner>;
  /** Connections the person marked Personal. */
  connections: PersonalConnections;
  /** "Use free local AI for my Private Bot". Off by default. */
  useLocalModels: boolean;
  /** "Let my Private Bot read my work memories" (read only). On by default
   * (Erick, 2026-10-02); it never writes to work memory either way. */
  readWorkMemory: boolean;
  /** "Let my Private Bot and Chibi talk". On by default (Erick, 2026-10-09). */
  chibiLink: boolean;
  /** When the owner migration ran (epoch ms); absent before it has. */
  ownersMigratedAt?: number;
  /** The Apple account on this Mac (apple-data.ts): Personal by nature, so
   * its record lives here. Set only through Settings → Accounts. */
  appleAccount?: AppleAccountRecord;
}

const NAME = /^[\w.@:+-]{1,200}$/;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const names = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && NAME.test(item)))] : [];

export function personalConfig(raw: unknown): PersonalConfig {
  const value = record(raw);
  const owners = record(value.engineOwners);
  const connections = record(value.connections);
  const migrated = value.ownersMigratedAt;
  const appleAccount = appleAccountRecord(value.appleAccount);
  return {
    engineOwners: Object.fromEntries(Object.entries(owners).filter(([id, owner]) => NAME.test(id) && isEngineOwner(owner))) as Record<string, EngineOwner>,
    connections: { mcpServers: names(connections.mcpServers), accounts: names(connections.accounts) },
    useLocalModels: value.useLocalModels === true,
    readWorkMemory: value.readWorkMemory !== false,
    chibiLink: value.chibiLink !== false,
    ...(typeof migrated === "number" && Number.isFinite(migrated) ? { ownersMigratedAt: migrated } : {}),
    ...(appleAccount ? { appleAccount } : {}),
  };
}

/** The value to store after one instance's owner changes. */
export function withEngineOwner(raw: unknown, instanceId: string, owner: EngineOwner): PersonalConfig {
  const current = personalConfig(raw);
  return { ...current, engineOwners: { ...current.engineOwners, [instanceId]: owner } };
}

/** Forget an instance that was removed. */
export function withoutEngineOwner(raw: unknown, instanceId: string): PersonalConfig {
  const current = personalConfig(raw);
  const { [instanceId]: _gone, ...rest } = current.engineOwners;
  return { ...current, engineOwners: rest };
}

/** The value to store after a connection is marked Personal, or not. */
export function withPersonalConnection(raw: unknown, kind: keyof PersonalConnections, id: string, personal: boolean): PersonalConfig {
  const current = personalConfig(raw);
  const list = current.connections[kind].filter((item) => item !== id);
  return { ...current, connections: { ...current.connections, [kind]: personal ? [...list, id] : list } };
}

export function withUseLocalModels(raw: unknown, useLocalModels: boolean): PersonalConfig {
  return { ...personalConfig(raw), useLocalModels };
}

export function withReadWorkMemory(raw: unknown, readWorkMemory: boolean): PersonalConfig {
  return { ...personalConfig(raw), readWorkMemory };
}

export function withChibiLink(raw: unknown, chibiLink: boolean): PersonalConfig {
  return { ...personalConfig(raw), chibiLink };
}

/** The one-time owner migration: every engine instance that exists before
 * owners did is the company's, so nothing silently changes for company work.
 * Returns the value to store, or undefined when the migration already ran. */
export function migrateEngineOwners(raw: unknown, instanceIds: Iterable<string>, now: number): PersonalConfig | undefined {
  const current = personalConfig(raw);
  if (current.ownersMigratedAt !== undefined) return undefined;
  const engineOwners = { ...current.engineOwners };
  for (const id of instanceIds) if (NAME.test(id) && !isEngineOwner(engineOwners[id])) engineOwners[id] = "company";
  return { ...current, engineOwners, ownersMigratedAt: now };
}

/** An instance's owner. The company connection (the Chibitek gateway and
 * every model the organisation hands out) is always the company's and locked. */
export function engineOwner(config: PersonalConfig, instanceId: string, companyManaged: boolean): EngineOwner {
  if (companyManaged) return "company";
  return config.engineOwners[instanceId] ?? "company";
}

// ── rules 1 and 2: which engines a bot may run on ────────────────────────

export interface OwnerCheck {
  /** The engine's owner. */
  owner: EngineOwner;
  /** The model is served by this Mac (a local Ollama or LM Studio model). */
  localModel?: boolean;
  /** The engine is the company connection (the gateway): never personal. */
  companyManaged?: boolean;
}

/** Compute eligibility only. Company model cost is checked at dispatch;
 * connections, memory and delegation retain their separate privacy rules.
 * The owner tag names who pays for an account; it does not wall it off
 * (Erick, 2026-10-24): a company bot may run on a Personal account, and
 * the Private Bot on a company one. Only the Private Bot's opt-in to local
 * models is read here. */
export function ownerAllows(bot: { personal?: unknown }, check: OwnerCheck, useLocalModels: boolean): boolean {
  if (isPersonalBot(bot) && check.localModel && !check.companyManaged) return check.owner === "personal" || useLocalModels;
  return true;
}

/** The sentence a manual pick (a person's or a client's) is refused with,
 * or undefined when the pick is allowed. */
export function ownerPickRefusal(bot: { personal?: unknown }, check: OwnerCheck, useLocalModels: boolean): string | undefined {
  if (ownerAllows(bot, check, useLocalModels)) return undefined;
  return "Turn on free local AI for your Private Bot, or choose an available online model.";
}

/** The parts of an engine the Private Bot's account count reads. */
export interface AccountCountCandidate {
  instanceId: string;
  driverKind: string;
  /** How it is paid for; undefined when Atomic can't tell (local engines). */
  billing?: Billing;
}

/** What Settings > Private Bot counts: the accounts marked Personal and the
 * subscription accounts (either owner), which the Private Bot and company
 * bots may both use. An account in both lists counts once in `total`. The
 * Computer is not an AI account. */
export function privateBotAccounts(
  candidates: readonly AccountCountCandidate[],
  owner: (instanceId: string) => EngineOwner,
): { personal: number; subscriptions: number; total: number } {
  const accounts = candidates.filter((candidate) => candidate.driverKind !== "boxAgent");
  const personal = new Set(accounts.filter((candidate) => owner(candidate.instanceId) === "personal").map((candidate) => candidate.instanceId));
  const subscriptions = new Set(accounts.filter((candidate) => candidate.billing === "subscription").map((candidate) => candidate.instanceId));
  return { personal: personal.size, subscriptions: subscriptions.size, total: new Set([...personal, ...subscriptions]).size };
}

/** An engine as described (EngineCandidate), for the account line. */
interface DescribedAccount {
  instanceId: string;
  driverKind: string;
  snapshot: { state: string; authenticated?: boolean };
  billing?: Billing;
}

/** GET /api/personal-bot's account counts: Personal accounts and every
 * signed-in subscription, either owner. Before the first describe only the
 * Personal tags are known. The company connection is never a subscription;
 * an engine used through an API key (`keyBased`) is not one either. */
export function privateBotAccountView<T extends DescribedAccount>(input: {
  described: readonly T[] | undefined;
  instances: readonly { instanceId: string; driverKind: string }[];
  owner: (instanceId: string) => EngineOwner;
  companyManaged: (instanceId: string) => boolean;
  keyBased: (candidate: T) => boolean;
}): { personalAccounts: number; subscriptionAccounts: number; availableAccounts: number } {
  const subscription = (candidate: T) => !input.companyManaged(candidate.instanceId) &&
    candidate.snapshot.state === "available" && candidate.snapshot.authenticated !== false &&
    (candidate.billing ?? (input.keyBased(candidate) ? "payPerUse" : DRIVER_BILLING[candidate.driverKind])) === "subscription";
  const candidates = input.described
    ? input.described.map((candidate) => ({ instanceId: candidate.instanceId, driverKind: candidate.driverKind,
      ...(subscription(candidate) ? { billing: "subscription" as const } : {}) }))
    : input.instances.map((instance) => ({ instanceId: instance.instanceId, driverKind: instance.driverKind }));
  const counts = privateBotAccounts(candidates, input.owner);
  return { personalAccounts: counts.personal, subscriptionAccounts: counts.subscriptions, availableAccounts: counts.total };
}

// ── rule 4: connections ──────────────────────────────────────────────────

/** The connections (MCP server names, or Google and Microsoft account ids)
 * a bot may use, from what it asked for: the Private Bot only personal
 * ones, every other bot never a personal one. */
export function connectionsFor(bot: { personal?: unknown }, requested: readonly string[], personal: readonly string[]): string[] {
  const mine = new Set(personal);
  return requested.filter((name) => (isPersonalBot(bot) ? mine.has(name) : !mine.has(name)));
}

// ── rule 5: no delegation either way ─────────────────────────────────────

/** Whether two bots may reach each other at all: never across the
 * personal line, and a personal bot (the Private Bot, or a subscription bot
 * of a personal account) reaches no other bot, personal or not. */
export function sameSideOfPersonalLine(
  from: { id?: unknown; personal?: unknown } | null | undefined,
  to: { id?: unknown; personal?: unknown } | null | undefined,
): boolean {
  if (!isPersonalBot(from) && !isPersonalBot(to)) return true;
  if (!isPersonalBot(from) || !isPersonalBot(to)) return false;
  return from?.id !== undefined && from.id === to?.id;
}

// ── rule 5's one exception: the Private Bot and Chibi link ──────────────

interface LinkShape {
  id?: unknown;
  personal?: unknown;
  subscription?: unknown;
  builtin?: string;
}

/** Whether the two bots are the Private Bot and Chibi (the Primary Bot), in
 * either order. A subscription bot of a personal account is not the Private
 * Bot and is never linked. */
export function isPrivateChibiPair(a: LinkShape | null | undefined, b: LinkShape | null | undefined): boolean {
  const privateBot = (bot: LinkShape | null | undefined) => isPersonalBot(bot) && !isSubscriptionBot(bot as { subscription?: unknown });
  const chibi = (bot: LinkShape | null | undefined) => Boolean(bot) && !isPersonalBot(bot) && isPrimaryBot(bot as { builtin?: string });
  return Boolean(a && b && a.id !== b.id && ((privateBot(a) && chibi(b)) || (chibi(a) && privateBot(b))));
}

/** Whether the link is on right now: the person's switch, the Private Bot
 * MDM key and the PrivateBotChibiLink MDM key together. The server sets the
 * reader once at start (server/index.ts); until then, and in every unit test
 * that does not set it, the link is off and the full wall stands. */
let chibiLinkOn: () => boolean = () => false;

export function setPrivateChibiLinkReader(read: () => boolean): void {
  chibiLinkOn = read;
}

export function privateChibiLinkOn(): boolean {
  try {
    return chibiLinkOn() === true;
  } catch {
    return false;
  }
}

/** The two bots are the Private Bot and Chibi and the link is on: they may
 * reach each other through the agents tools, and nothing else crosses. */
export function privateChibiLinked(a: LinkShape | null | undefined, b: LinkShape | null | undefined): boolean {
  return isPrivateChibiPair(a, b) && privateChibiLinkOn();
}

/** What one message or handoff across the link records in the admin
 * activity log: ids and counts only, never the words. */
export interface PrivateChibiLinkAudit {
  direction: "chibi-to-private" | "private-to-chibi";
  tool: "ask_bot" | "delegate_bot" | "start_thread" | "coordinate_bots";
  fromBotId: string;
  toBotId: string;
  sourceThreadId: string;
  targetThreadId?: string;
  characters: number;
}

export function privateChibiLinkAudit(
  from: { id: string; personal?: unknown },
  to: { id: string },
  tool: PrivateChibiLinkAudit["tool"],
  sourceThreadId: string,
  message: string,
  targetThreadId?: string,
): PrivateChibiLinkAudit {
  return {
    direction: isPersonalBot(from) ? "private-to-chibi" : "chibi-to-private",
    tool, fromBotId: from.id, toBotId: to.id, sourceThreadId,
    ...(targetThreadId ? { targetThreadId } : {}),
    characters: message.length,
  };
}

// ── rule 7: it never spawns bots ─────────────────────────────────────────

/** The agents endpoints that create bots, plan or change teams, or make and
 * run rooms. The Private Bot (and every personal bot) is refused all of them
 * at the server, before any other check: it reaches company work only by
 * asking Chibi, who routes it. The tools behind them are also left out of a
 * Private Bot turn's catalog (PRIVATE_BOT_HIDDEN_TOOLS, agent-tool-policy.ts). */
export const PRIVATE_BOT_DENIED_INTERNAL_PATHS: ReadonlySet<string> = new Set([
  "/api/internal/create-bot",
  "/api/internal/bot-interview",
  "/api/internal/team-setup-catalog",
  "/api/internal/team-setup-requests",
  "/api/internal/bot-deletion-requests",
  "/api/internal/create-room",
  "/api/internal/manage-room",
  "/api/internal/post-to-room",
]);

/** Why a personal bot's agents call is refused before it runs, or undefined. */
export function privateBotInternalRefusal(sender: { personal?: unknown } | null | undefined, path: string): string | undefined {
  return isPersonalBot(sender) && PRIVATE_BOT_DENIED_INTERNAL_PATHS.has(path) ? PERSONAL_BOT_REFUSALS.noSpawn : undefined;
}

// ── the roster invariants (store) ────────────────────────────────────────

interface RosterShape {
  id: string;
  name: string;
  personal?: unknown;
  subscription?: unknown;
  builtin?: string;
  chiefOfStaff?: boolean;
  section?: string;
  managedSections?: string[];
  peers?: string[];
}

/** Why a staged roster breaks the Private Bot's invariants, or undefined:
 * at most one Private Bot (subscription bots of personal accounts are not
 * counted: there is one per account, shared/subscription-bots.ts); every
 * personal bot never Chibi, a Chief or the Primary Bot; never named Chibi;
 * outside every team; no peers. */
export function personalBotViolation(roster: readonly RosterShape[]): string | undefined {
  const personal = roster.filter((bot) => isPersonalBot(bot));
  if (personal.filter((bot) => !isSubscriptionBot(bot)).length > 1) return PERSONAL_BOT_REFUSALS.exists;
  for (const bot of personal) {
    if (bot.builtin === CHIEF_OF_STAFF_BUILTIN || bot.chiefOfStaff || bot.managedSections?.length) return PERSONAL_BOT_REFUSALS.role;
    if (personalBotNameError(bot.name)) return PERSONAL_BOT_REFUSALS.name;
    if (bot.section?.trim()) return PERSONAL_BOT_REFUSALS.team;
    if (bot.peers?.length) return PERSONAL_BOT_REFUSALS.delegation;
    if (roster.some((other) => other.id !== bot.id && other.peers?.includes(bot.id))) return PERSONAL_BOT_REFUSALS.delegation;
  }
  return undefined;
}

/** The refusal for a PATCH-style body against `bot`, before any work: the
 * fields that would break a rule. `personal` itself is never accepted from a
 * request: the Private Bot is created only through /api/personal-bot. */
export function personalBotPatchRefusal(
  bot: { id: string; personal?: unknown } | null | undefined,
  body: Record<string, unknown>,
  context: { personalBotId?: string; personalBotIds?: readonly string[]; personalConnections: PersonalConnections },
): string | undefined {
  if (Object.hasOwn(body, "personal")) return PERSONAL_BOT_REFUSALS.notCreatedHere;
  if (!bot) return undefined;
  if (!isPersonalBot(bot)) {
    // A company bot may not take the Private Bot as a peer, nor a personal connection.
    const personalIds = [context.personalBotId, ...(context.personalBotIds ?? [])].filter(Boolean);
    if (Array.isArray(body.peers) && body.peers.some((id) => personalIds.includes(id))) return PERSONAL_BOT_REFUSALS.delegation;
    const personalMcp = new Set(context.personalConnections.mcpServers);
    if (Array.isArray(body.mcpServers) && body.mcpServers.some((name) => typeof name === "string" && personalMcp.has(name))) {
      return PERSONAL_BOT_REFUSALS.personalConnection;
    }
    const personalAccounts = new Set(context.personalConnections.accounts);
    if (Array.isArray(body.accounts) && body.accounts.some((id) => typeof id === "string" && personalAccounts.has(id))) {
      return PERSONAL_BOT_REFUSALS.personalConnection;
    }
    return undefined;
  }
  const nameError = personalBotNameError(body.name);
  if (nameError) return nameError;
  if (body.chiefOfStaff === true || (Array.isArray(body.managedSections) && body.managedSections.length)) return PERSONAL_BOT_REFUSALS.role;
  if (typeof body.section === "string" && body.section.trim()) return PERSONAL_BOT_REFUSALS.team;
  if (Array.isArray(body.peers) && body.peers.length) return PERSONAL_BOT_REFUSALS.delegation;
  if (body.visibility !== undefined && body.visibility !== null && body.visibility !== "everyone") return PERSONAL_BOT_REFUSALS.team;
  const mcp = new Set(context.personalConnections.mcpServers);
  if (Array.isArray(body.mcpServers) && body.mcpServers.some((name) => typeof name !== "string" || !mcp.has(name))) {
    return PERSONAL_BOT_REFUSALS.companyConnection;
  }
  const accounts = new Set(context.personalConnections.accounts);
  if (Array.isArray(body.accounts) && body.accounts.some((id) => typeof id !== "string" || !accounts.has(id))) {
    return PERSONAL_BOT_REFUSALS.companyConnection;
  }
  return undefined;
}

// ── rule 6: MDM ──────────────────────────────────────────────────────────

/** The organisation's PersonalBot key, read with the same reader the app
 * uses for its other MDM keys (electron/managed-prefs.mjs). Cached: turns
 * read it synchronously; it is read again at boot, every few minutes and
 * whenever Settings opens the Private Bot page.
 *
 * Tests point `OMB_TEST_MANAGED_PREFS_FILE` at a JSON file holding the
 * profile's dictionary; it is never set outside tests. */
export class PersonalBotMdm {
  private current: ManagedPreferences | undefined;
  private reading: Promise<void> | undefined;
  private readonly read: () => Promise<ManagedPreferences>;

  constructor(read: () => Promise<ManagedPreferences> = defaultRead) {
    this.read = read;
  }

  policy(): PersonalBotPolicy {
    return this.current?.personalBot === "disabled" ? "disabled" : "allowed";
  }

  allowed(): boolean {
    return this.policy() === "allowed";
  }

  /** MDM SubscriptionBots (shared/subscription-bots.ts), read with the same
   * cache: `auto` (the default) or `off`. */
  subscriptionBots(): "auto" | "off" {
    return this.current?.subscriptionBots === "off" ? "off" : "auto";
  }

  /** The profile set SubscriptionBots (Settings shows "Managed by your organization"). */
  subscriptionBotsManaged(): boolean {
    return this.current?.locked.subscriptionBots === true;
  }

  /** MDM PawTemplate (server/paw/templates.ts), read with the same cache:
   * a built-in template name or an https URL, null when unset. */
  pawTemplate(): string | null {
    return this.current?.pawTemplate ?? null;
  }

  /** MDM GoogleDomain: the company's email domain, when the profile names it. */
  googleDomain(): string | null {
    return this.current?.googleDomain ?? null;
  }

  /** MDM HipaaMode (server/hipaa.ts), read with the same cache: "on", "off"
   * or null when the profile does not set it. */
  hipaaMode(): "on" | "off" | null {
    return this.current?.hipaaMode ?? null;
  }

  /** The profile set the key (Settings shows "Managed by your organization"). */
  managed(): boolean {
    return this.current?.locked.personalBot === true;
  }

  /** MDM PrivateBotChibiLink: the organisation lets the person decide
   * (`allowed`, the default) or keeps the Private Bot and Chibi apart. */
  chibiLinkAllowed(): boolean {
    return this.current?.privateBotChibiLink !== "disabled";
  }

  /** The profile set PrivateBotChibiLink (Settings shows "Managed by your organization"). */
  chibiLinkManaged(): boolean {
    return this.current?.locked.privateBotChibiLink === true;
  }

  /** NexusMemory=always: Always save to Nexus is on and locked
   * (server/nexus-memory). Read from the same cached profile. */
  nexusMemoryAlways(): boolean {
    return this.current?.nexusMemory === "always";
  }

  /** MDM WatchAlongPublicTranscript, WatchAlongAppClient and
   * WatchAlongOnDeviceSpeech (server/watch-along/kill-switches.ts), read with
   * the same cache. */
  watchAlong(): { publicTranscript: "on" | "off" | null; appClient: "on" | "off" | null; onDeviceSpeech: "on" | "off" | null } {
    return {
      publicTranscript: this.current?.watchAlongPublicTranscript ?? null,
      appClient: this.current?.watchAlongAppClient ?? null,
      onDeviceSpeech: this.current?.watchAlongOnDeviceSpeech ?? null,
    };
  }

  /** HipaaMode=on: nothing marked as patient data is written to Nexus. */
  hipaaManaged(): boolean {
    return this.current?.hipaaMode === "on";
  }

  /** Read the profile again; never throws (unreadable means unmanaged). */
  refresh(): Promise<void> {
    this.reading ??= this.read().then((prefs) => { this.current = prefs; }, () => undefined)
      .finally(() => { this.reading = undefined; });
    return this.reading;
  }
}

async function defaultRead(): Promise<ManagedPreferences> {
  const file = process.env.OMB_TEST_MANAGED_PREFS_FILE;
  if (file) {
    try {
      return parseManagedPreferences(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      return parseManagedPreferences({});
    }
  }
  return readManagedPreferences();
}

/** A store refusal that would break a Private Bot rule. Carries an HTTP
 * status so the server's catch-all answers 403 with the sentence. */
export class PersonalBotError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "PersonalBotError";
  }
}
