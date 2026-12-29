// Atomic's cardinal rule (Erick, 2026-10-02): Atomic always writes back to
// Nexus, per person — session outcomes, handoffs, documents and media — and
// reads Nexus back whenever a session needs context. This is the harness side:
// deterministic hooks the bots cannot forget to call.
//
// What is written, and when:
//   - Every settled bot turn: one compact outcome (asked, done, decisions,
//     next steps, links) built from the bot's final message and the digest.
//   - Handoffs and documents a bot wrote during that turn.
//   - Images, audio and video a bot made or the person attached (setting).
// Every write carries its source: surface, bot, thread id and origin URL;
// Nexus stamps the person from the sign-in and the time itself.
//
// Rules: the Private Bot's memories, outcomes and files are written to the
// person's Nexus under the personal scope, and every call made for it is
// signed with this computer's Private Bot key (server/private-scope-key.ts).
// Nexus returns personal-scope items only to such signed calls, so Chibi,
// company bots and anything else never see them (Erick, 2026-10-02;
// docs/chibitek/team-room-and-personal-bot.md, "Private Bot privacy"). The
// Private Bot may also read the person's work memories, read only, when
// "Let my Private Bot read my work memories" is on. When the person marks the
// `nexus` connection Personal (their own Nexus), company bots stop using it.
// HIPAA mode skips
// anything marked as patient data. Nothing that looks like a secret is
// uploaded (outcomes are masked; files are refused). Writes queue on disk and
// retry until Nexus confirms them.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { customMcpServers, type AppConfig, type CustomMcpServer } from "../config.ts";
import type { NexusGuardOptions, NexusSignInRefresh } from "./backoff.ts";
import { NexusConnectingError, NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusLanes, type NexusLinkStatus } from "./lane-clients.ts";
import { NEXUS_LANES, type NexusLane } from "./lanes.ts";
import { botMemoryItem, type BotMemoryItem } from "./bot-memory-item.ts";
import { buildSessionOutcome, promptText, type OutcomeToolResult } from "./outcome.ts";
import { NEXUS_FILE_MAX_BYTES, NexusOutbox, type OutboxStatus } from "./outbox.ts";
import {
  classifyBotFile,
  containsSecret,
  desktopSurface,
  hipaaModeOn,
  isMediaMime,
  isTextMime,
  mimeForPath,
  scopeForBot,
  scrubSecrets,
  type NexusFileKind,
  type NexusScope,
  type NexusSurface,
} from "./policy.ts";
import { DEFAULT_BUDGET_CHARS, fetchReadBack, formatReadBack, withTimeout } from "./readback.ts";
import { hostname } from "node:os";
import { isPersonalBot } from "../../shared/personal-bot.ts";
import { loadOrCreatePrivateScopeKey, privateScopeRegisterArgs, withPrivateProof, type PrivateScopeKey } from "../private-scope-key.ts";

export { botMemoryItem, type BotMemoryItem } from "./bot-memory-item.ts";
export { surfaceForRequest } from "./policy.ts";
export type { NexusSurface } from "./policy.ts";

export interface MemoryBot {
  id: string;
  name: string;
  personal?: true;
  hipaa?: unknown;
}

export interface NexusMemorySettings {
  alwaysSave: boolean;
  saveMedia: boolean;
  mediaMaxMb: number;
  readBack: boolean;
  /** The organization turned Always save to Nexus on and locked it. */
  locked: boolean;
  /** HIPAA mode from the workspace or the organization. */
  hipaa: boolean;
  /** A `nexus` MCP server is configured. */
  connected: boolean;
  /** The `nexus` connection is marked Personal: it is the person's own
   * Nexus, used only by the Private Bot. */
  personalConnection: boolean;
}

/** Where one bot's memory goes: the configured Nexus, or nowhere off this
 * computer. */
export type NexusRoute = { to: "nexus"; scope: NexusScope } | { to: "local"; reason: "personal_connection" };

/** The Private Bot always writes to Nexus in the personal scope (signed);
 * company bots in the work scope, unless the `nexus` connection is marked
 * Personal (the person's own Nexus), which only the Private Bot uses. */
export function nexusRouteFor(bot: { id: string; personal?: unknown }, personalConnection: boolean): NexusRoute {
  const scope = scopeForBot(bot);
  if (scope === "personal") return { to: "nexus", scope };
  return personalConnection ? { to: "local", reason: "personal_connection" } : { to: "nexus", scope };
}

/** What a bot may read from Nexus: company bots the work scope only; the
 * Private Bot its own personal scope, plus work memories (read only) when
 * the person allows it. */
export type NexusReadScope = NexusScope | "all";
export function readScopeFor(bot: { personal?: unknown }, readWorkMemory: boolean): NexusReadScope {
  if (!isPersonalBot(bot)) return "work";
  return readWorkMemory ? "all" : "personal";
}

/** Nexus tools that only read. Without a registered key, a Private Bot read
 * falls back to what a work read may see; a write is sent as is (Nexus keeps
 * a personal write hidden from everyone until the key is registered). */
const READ_TOOLS = new Set(["memory_search", "memory_list", "memory_get", "files_list", "files_get", "fact_recall", "fact_list"]);

export interface NexusMemoryDeps {
  dataDir: string;
  config: () => AppConfig;
  /** NexusMemory / HipaaMode MDM keys, already read and cached. */
  mdm: () => { nexusMemoryAlways: boolean; hipaaManaged: boolean };
  /** A bot's local MEMORY.md and the bot, for the offline-copy sync. */
  localMemory?: (botId: string) => { bot: MemoryBot; text: string } | null;
  /** True when the person marked the `nexus` connection Personal. */
  personalConnection?: () => boolean;
  /** "Let my Private Bot read my work memories" (Settings > Private Bot). */
  readWorkMemory?: () => boolean;
  /** This computer's Private Bot key; loaded from the data folder by default. */
  privateKey?: () => PrivateScopeKey;
  /** Tests: the client for one lane (lanes.ts) instead of a real bridge. */
  clientFor?: (cfg: AppConfig, lane: NexusLane) => NexusToolClient | null;
  serverSpec?: (spec: CustomMcpServer | undefined) => CustomMcpServer | undefined; signIn?: NexusSignInRefresh; // the `nexus` server with the Chibitek sign-in, and its refresh (server/chibitek-mcp-signin.ts)
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => number; retry?: NexusGuardOptions; // jitter and the pause before the one retry; tests pass fixed ones
  log?: (message: string) => void;
}

export interface TurnRecord {
  bot: MemoryBot;
  threadId: string;
  turnId: string;
  prompt: string;
  reply: string;
  ok: boolean;
  stopReason?: string;
  tools: string[];
  toolResults?: OutcomeToolResult[];
  /** Files the turn changed (from the checkpoint diff), relative to cwd. */
  changedFiles: string[];
  cwd?: string;
  /** Absolute paths named by the turn's file-writing tools, already limited
   * to the turn's own folders (turn-files.ts). */
  writtenFiles?: string[];
  /** Files the person attached to the message, with the name they gave it. */
  attachments: Array<{ path: string; name?: string }>;
  /** Images the bot produced (absolute paths). */
  botMedia: string[];
  where?: string;
}

export type SkipReason = "off" | "not_connected" | "personal_connection" | "hipaa" | "secret" | "too_large" | "not_kept" | "unreadable" | "media_off" | "queued_already" | "outbox_full";

const MB = 1024 * 1024;
const DEFAULT_MEDIA_MAX_MB = 10;
const DOC_MAX_BYTES = 10 * MB;
const READBACK_TTL_MS = 10 * 60_000;
const READBACK_TIMEOUT_MS = 2_500;
const LOCAL_NOTE_MAX_CHARS = 24_000;

/**
 * Whose Nexus a message belongs to. Nexus writes go to the person signed in
 * on this computer's bridge. A message from someone else on a shared
 * workspace (a different signed-in email) is neither written to nor read
 * from that person's Nexus: their memory is theirs.
 */
export function fromOwner(sender: { name?: string } | undefined, ownerEmail: string | undefined): boolean {
  const name = sender?.name?.trim().toLowerCase() ?? "";
  if (!name.includes("@")) return true;
  const owner = ownerEmail?.trim().toLowerCase() ?? "";
  return owner !== "" && owner === name;
}

/** Where one bot's memory lives, in the words Settings uses (bot settings >
 * Memory). "connected": saved to the person's Nexus. Every other state keeps
 * the bot's memory on this computer, and says why. */
export type BotMemoryState = "connected" | "not_connected" | "off" | "hipaa_bot" | "personal_connection";

export interface BotMemoryView {
  state: BotMemoryState;
  /** The scope this bot reads and writes when connected. */
  scope: NexusScope;
  /** Workspace or organization HIPAA mode: items marked as patient data stay
   * on this computer even when the bot is connected. */
  hipaaMode: boolean;
  readBack: boolean;
  pending: number;
  lastSentAt: number | null;
  lastError: string | null;
}

export function threadOriginUrl(threadId: string, botId: string): string {
  return `atomic://thread/${encodeURIComponent(threadId)}?bot=${encodeURIComponent(botId)}`;
}

export class NexusMemory {
  readonly outbox: NexusOutbox;
  private readonly surfaces = new Map<string, NexusSurface>();
  private readonly readBackCache = new Map<string, { at: number; text: string }>();
  /** The interactive and the bulk connection, each with its own wait (lane-clients.ts). */
  private readonly lanes: NexusLanes;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  private readonly deps: NexusMemoryDeps;
  /** The Private Bot's key is registered with Nexus (or not, until when). */
  private privateRegistered = false;
  private privateRetryAt = 0;
  private privateKeyCache: PrivateScopeKey | null = null;
  /** The bot's local MEMORY.md, mirrored to one Nexus memory per bot. */
  private readonly notesPath: string;
  private notes: Record<string, { hash: string; id?: string; synced?: string; scope: NexusScope }> = {};
  private notesSyncing = false;
  private notesRetryAt = 0;

  constructor(deps: NexusMemoryDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((message) => console.warn(`[nexus-memory] ${message}`));
    const configured = () => customMcpServers(deps.config()).nexus;
    this.lanes = new NexusLanes({
      spec: () => (deps.serverSpec ? deps.serverSpec(configured()) : configured()),
      ...(deps.clientFor ? { clientFor: (lane: NexusLane) => deps.clientFor!(deps.config(), lane) } : {}),
      now: this.now, log: (message) => this.log(message), signIn: deps.signIn, retry: deps.retry,
    });
    this.outbox = new NexusOutbox(join(deps.dataDir, "nexus-outbox"), this.now);
    this.notesPath = join(deps.dataDir, "nexus-outbox", "local-notes.json");
    try {
      const raw = JSON.parse(readFileSync(this.notesPath, "utf8")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) this.notes = raw as typeof this.notes;
    } catch {
      this.notes = {};
    }
  }

  // ── settings ───────────────────────────────────────────────────────────

  settings(): NexusMemorySettings {
    const cfg = this.deps.config();
    const own = cfg.nexusMemory ?? {};
    const mdm = this.deps.mdm();
    const env = this.deps.env ?? process.env;
    const workspaceHipaa = env.ATOMIC_HIPAA_MODE === "1" || env.ATOMIC_HIPAA_MODE?.toLowerCase() === "true";
    return {
      alwaysSave: mdm.nexusMemoryAlways ? true : own.alwaysSave !== false,
      saveMedia: own.saveMedia !== false,
      mediaMaxMb: Math.min(Math.max(own.mediaMaxMb ?? DEFAULT_MEDIA_MAX_MB, 1), 25),
      readBack: own.readBack !== false,
      locked: mdm.nexusMemoryAlways,
      hipaa: workspaceHipaa || mdm.hipaaManaged,
      connected: Boolean(customMcpServers(cfg).nexus) || Boolean(this.deps.clientFor),
      personalConnection: this.deps.personalConnection?.() === true,
    };
  }

  /** Where this bot's memory goes (see nexusRouteFor). */
  routeFor(bot: { id: string; personal?: unknown }): NexusRoute {
    return nexusRouteFor(bot, this.settings().personalConnection);
  }

  private hipaaContext() {
    const s = this.settings();
    return { workspace: s.hipaa, managed: false };
  }

  /** The one client for every Nexus call. Each call travels on the lane its
   * tool and arguments name (lanes.ts), behind that lane's own back-off, so a
   * file transfer never holds up or fails anything else. */
  getClient(): NexusToolClient | null {
    return this.lanes.client();
  }

  // ── the Private Bot's signed calls ─────────────────────────────────────

  private privateKey(): PrivateScopeKey {
    this.privateKeyCache ??= this.deps.privateKey?.() ?? loadOrCreatePrivateScopeKey(this.deps.dataDir);
    return this.privateKeyCache;
  }

  /** Register this computer's Private Bot key with Nexus once (trust on
   * first use, or already there). False when Nexus can't take it yet (an
   * older Nexus, or another computer registered first): then calls go
   * unsigned and Nexus treats them as work reads; tried again in an hour. */
  private async ensurePrivateKey(client: NexusToolClient): Promise<boolean> {
    if (this.privateRegistered) return true;
    if (this.now() < this.privateRetryAt) return false;
    try {
      const key = this.privateKey();
      const status = await client.call("private_scope_status", { public_key: key.publicKey });
      if (status.this_key_active !== true) {
        await client.call("private_scope_register", privateScopeRegisterArgs(key, `Atomic on ${hostname().slice(0, 80)}`));
      }
      this.privateRegistered = true;
      return true;
    } catch (error) {
      // Nexus down: try again with everything else. Nexus answering that it
      // can't take the key yet (an older Nexus, or migration 018 not applied)
      // is not a reason to hold the queue: go on unsigned.
      if (error instanceof NexusUnavailableError) throw error;
      this.privateRetryAt = this.now() + 60 * 60_000;
      this.log(`the Private Bot key is not registered with Nexus: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** A client for the Private Bot's calls: each one carries its proof. */
  private signedClient(client: NexusToolClient): NexusToolClient {
    return {
      call: async (tool, args, timeoutMs) => {
        if (await this.ensurePrivateKey(client)) return client.call(tool, withPrivateProof(this.privateKey(), tool, args), timeoutMs);
        if (!READ_TOOLS.has(tool)) return client.call(tool, args, timeoutMs);
        if (args.scope === "personal") throw new NexusUnavailableError("The Private Bot's key is not registered with Nexus yet");
        return client.call(tool, args.scope === "all" ? { ...args, scope: "work" } : args, timeoutMs);
      },
      close: () => client.close(),
    };
  }

  /** Register the key now, when a Private Bot exists (at start), so no
   * other caller can register first. */
  async registerPrivateKey(): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;
    try {
      return await this.ensurePrivateKey(client);
    } catch {
      return false;
    }
  }

  private clientForBot(bot: { personal?: unknown }): NexusToolClient | null {
    const client = this.getClient();
    if (!client) return null;
    return isPersonalBot(bot) ? this.signedClient(client) : client;
  }

  private readScope(bot: { personal?: unknown }): NexusReadScope {
    return readScopeFor(bot, this.deps.readWorkMemory?.() !== false);
  }

  // ── surfaces ───────────────────────────────────────────────────────────

  /** Remember which surface the latest message on a thread came from. */
  noteSurface(threadId: string, surface: NexusSurface): void {
    this.surfaces.set(threadId, surface);
    if (this.surfaces.size > 5_000) this.surfaces.delete(this.surfaces.keys().next().value!);
  }

  surfaceFor(threadId: string): NexusSurface {
    return this.surfaces.get(threadId) ?? desktopSurface(this.deps.platform);
  }

  private writeSource(bot: MemoryBot, threadId: string) {
    return {
      surface: this.surfaceFor(threadId),
      bot: bot.name.slice(0, 120),
      thread_id: threadId,
      origin_url: threadOriginUrl(threadId, bot.id),
      scope: scopeForBot(bot),
    };
  }

  // ── writes ─────────────────────────────────────────────────────────────

  /** The settled-turn hook: one outcome, plus the turn's files. Never throws. */
  recordTurn(turn: TurnRecord): { outcome: "queued" | SkipReason; files: Array<{ path: string; result: "queued" | SkipReason }> } {
    const files: Array<{ path: string; result: "queued" | SkipReason }> = [];
    try {
      const settings = this.settings();
      if (!settings.alwaysSave) return { outcome: "off", files };
      // No Nexus server configured at all: nothing to send to, so nothing is
      // queued. (Configured but unreachable is different: that queues.)
      if (!settings.connected) return { outcome: "not_connected", files };
      const route = nexusRouteFor(turn.bot, settings.personalConnection);
      if (route.to === "local") return { outcome: route.reason, files };
      const hipaa = hipaaModeOn(this.hipaaContext(), turn.bot);
      const outcome = this.queueOutcome(turn, hipaa);
      for (const file of turn.attachments) {
        files.push({
          path: file.name ?? basename(file.path),
          result: this.queueFile({ bot: turn.bot, threadId: turn.threadId, path: file.path, origin: "person", ...(file.name ? { displayPath: file.name } : {}) }),
        });
      }
      for (const path of turn.botMedia) files.push({ path, result: this.queueFile({ bot: turn.bot, threadId: turn.threadId, path, origin: "bot" }) });
      for (const rel of turn.changedFiles) {
        const path = turn.cwd && !isAbsolute(rel) ? resolve(turn.cwd, rel) : rel;
        if (!classifyBotFile(rel)) continue;
        files.push({ path: rel, result: this.queueFile({ bot: turn.bot, threadId: turn.threadId, path, origin: "bot", displayPath: rel }) });
      }
      for (const path of turn.writtenFiles ?? []) {
        if (!classifyBotFile(path)) continue;
        const display = turn.cwd && path.startsWith(`${resolve(turn.cwd)}/`) ? path.slice(resolve(turn.cwd).length + 1) : basename(path);
        files.push({ path: display, result: this.queueFile({ bot: turn.bot, threadId: turn.threadId, path, origin: "bot", displayPath: display }) });
      }
      this.kick();
      return { outcome, files };
    } catch (error) {
      this.log(`turn write-back skipped: ${error instanceof Error ? error.message : String(error)}`);
      return { outcome: "unreadable", files };
    }
  }

  private queueOutcome(turn: TurnRecord, hipaa: boolean): "queued" | SkipReason {
    if (hipaa) return "hipaa";
    const outcome = buildSessionOutcome({
      botName: turn.bot.name,
      prompt: turn.prompt,
      reply: turn.reply,
      ok: turn.ok,
      stopReason: turn.stopReason,
      tools: turn.tools,
      toolResults: turn.toolResults,
      files: turn.changedFiles,
      where: turn.where,
    });
    const source = this.writeSource(turn.bot, turn.threadId);
    // Outcomes are written with any secret masked: the shape survives, the value never leaves.
    const queued = this.outbox.enqueue({
      private: isPersonalBot(turn.bot),
      key: `outcome:${turn.threadId}:${turn.turnId}`,
      tool: "memory_write",
      args: {
        layer: "journal",
        title: scrubSecrets(outcome.title),
        content: scrubSecrets(outcome.content),
        what: scrubSecrets(outcome.what),
        result: scrubSecrets(outcome.result),
        ...(outcome.next_steps ? { next_steps: scrubSecrets(outcome.next_steps) } : {}),
        tags: [...outcome.tags, source.surface], ...outcome.clientLink,
        source_message_id: `atomic:${turn.threadId}:${turn.turnId}`,
        write_source: source,
      },
    });
    return queued ? "queued" : this.outbox.status().lastError ? "outbox_full" : "queued_already";
  }

  /** Queue a Watch-Along session (docs/chibitek/watch-along/spec.md,
   * decision 9): its summary, comments, claim cards, detections and short
   * quotes, never the transcript. One record per thread and video, so a
   * second end of the same video queues nothing. Same switches and scope as
   * a turn's outcome: work for work bots, personal (signed) for the Private
   * Bot. */
  recordWatchSession(input: { bot: MemoryBot; threadId: string; videoId: string; title: string; content: string; result: string }): "queued" | SkipReason {
    try {
      const settings = this.settings();
      if (!settings.alwaysSave) return "off";
      if (!settings.connected) return "not_connected";
      const route = nexusRouteFor(input.bot, settings.personalConnection);
      if (route.to === "local") return route.reason;
      if (hipaaModeOn(this.hipaaContext(), input.bot)) return "hipaa";
      const source = this.writeSource(input.bot, input.threadId);
      const queued = this.outbox.enqueue({
        private: isPersonalBot(input.bot),
        key: `watch:${input.threadId}:${input.videoId}`,
        tool: "memory_write",
        args: {
          layer: "journal",
          title: scrubSecrets(input.title),
          content: scrubSecrets(input.content),
          what: scrubSecrets(input.title),
          result: scrubSecrets(input.result),
          tags: ["watch-along", source.surface],
          source_message_id: `atomic:${input.threadId}:watch:${input.videoId}`,
          write_source: source,
        },
      });
      if (queued) this.kick();
      return queued ? "queued" : this.outbox.status().lastError ? "outbox_full" : "queued_already";
    } catch (error) {
      this.log(`watch session write-back skipped: ${error instanceof Error ? error.message : String(error)}`);
      return "unreadable";
    }
  }

  /** Queue one file: a bot's handoff, document or media, or a person's attachment. */
  queueFile(input: { bot: MemoryBot; threadId: string; path: string; origin: "bot" | "person"; displayPath?: string }): "queued" | SkipReason {
    const settings = this.settings();
    if (!settings.alwaysSave) return "off";
    if (!settings.connected) return "not_connected";
    const route = nexusRouteFor(input.bot, settings.personalConnection);
    if (route.to === "local") return route.reason;
    // Never send this computer's folder layout: a relative path inside the
    // turn's folder, or just the file name.
    const display = input.displayPath ?? basename(input.path);
    const classified = classifyBotFile(display);
    const mime = classified?.mime ?? mimeForPath(input.path);
    if (!mime) return "not_kept";
    let kind: NexusFileKind;
    if (input.origin === "person") kind = isMediaMime(mime) ? "media" : "attachment";
    else if (classified) kind = classified.kind;
    else return "not_kept";
    const media = isMediaMime(mime);
    if (media && !settings.saveMedia) return "media_off";
    if (hipaaModeOn(this.hipaaContext(), input.bot)) return "hipaa";

    let size: number;
    try {
      size = statSync(input.path).size;
    } catch {
      return "unreadable";
    }
    // The person's media-size setting or the document limit, and never more than Nexus takes in one call (outbox.ts, NEXUS_FILE_MAX_BYTES).
    const cap = Math.min(media ? settings.mediaMaxMb * MB : DOC_MAX_BYTES, NEXUS_FILE_MAX_BYTES);
    if (size > cap) {
      this.log(`did not upload ${basename(display)}: ${size} bytes is too large (the limit for ${media ? "media" : "a document"} is ${cap} bytes)`);
      return "too_large";
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(input.path);
    } catch {
      return "unreadable";
    }
    // Secret scan before anything leaves this machine. Binary formats are
    // scanned as text too: a key pasted into a PDF or screenshot's metadata
    // still reads as a key.
    // Media is scanned where text can hide (headers and trailing metadata),
    // not across megabytes of pixels or samples.
    const asText = isTextMime(mime)
      ? bytes.toString("utf8")
      : bytes.length > 1_310_720
        ? `${bytes.subarray(0, MB).toString("latin1")}\n${bytes.subarray(bytes.length - 262_144).toString("latin1")}`
        : bytes.toString("latin1");
    if (containsSecret(asText)) {
      this.log(`refused to upload ${basename(display)}: it looks like it contains a secret`);
      return "secret";
    }

    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const queued = this.outbox.enqueue({
      private: isPersonalBot(input.bot),
      key: `file:${input.threadId}:${sha256}`,
      tool: "files_write",
      args: {
        kind,
        filename: basename(display),
        content_type: mime,
        sha256,
        title: display.length <= 300 ? display : basename(display),
        tags: ["atomic", kind, input.origin === "person" ? "attached" : "bot-made"],
        write_source: this.writeSource(input.bot, input.threadId),
      },
      bytes,
    });
    if (queued) this.kick();
    return queued ? "queued" : this.outbox.status().lastError ? "outbox_full" : "queued_already";
  }

  // ── sending ────────────────────────────────────────────────────────────

  start(): void {
    this.stopped = false;
    this.kick(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    void this.lanes.close();
  }

  /** Send now, or when the next retry is due. Each lane is scheduled by its
   * own queue and its own wait; a lane that is sending right now asks again
   * when it is done. */
  private kick(delayMs?: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const now = this.now();
    const waits: number[] = [];
    const wait = (lane: NexusLane, due: number) => waits.push(Math.max(delayMs ?? due - now, this.lanes.backoff(lane).remainingMs(now), 0));
    for (const lane of NEXUS_LANES) {
      const due = this.outbox.sending(lane) ? null : this.outbox.nextDueAt(lane);
      if (due !== null) wait(lane, due);
    }
    if (this.unsyncedNotes() && !this.notesSyncing) wait("interactive", Math.max(this.notesRetryAt, now));
    if (waits.length === 0) return;
    // The small writes and the file transfers each go on their own, so neither waits for the other.
    this.timer = setTimeout(() => { for (const lane of NEXUS_LANES) void this.send(lane).finally(() => this.kick()); }, Math.min(...waits));
    this.timer.unref?.();
  }

  /** Send one lane's due writes (and, with the small writes, every changed
   * MEMORY.md). Returns how many writes Nexus confirmed. */
  private async send(lane: NexusLane): Promise<number> {
    const client = this.getClient();
    if (!client) return 0;
    if (lane === "interactive") await this.syncLocalNotes(client);
    try {
      return await this.outbox.drainLane(lane, client, this.signedClient(client));
    } catch (error) {
      this.log(`drain failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  /** Drain the outbox once, files included. Returns how many writes Nexus confirmed. */
  async flush(): Promise<number> {
    const sent = await Promise.all(NEXUS_LANES.map((lane) => this.send(lane)));
    return sent.reduce((total, count) => total + count, 0);
  }

  /** "Send now" in Settings: waits for the small writes only. A file upload
   * is started and left to finish on its own; status() says what is waiting. */
  async sendNow(): Promise<number> {
    void this.send("bulk").finally(() => this.kick());
    return this.send("interactive").finally(() => this.kick());
  }

  /** `link.state` is about Nexus itself (the interactive lane only); files
   * waiting or failing to upload are `uploads` and `link.transfers`. */
  status(): OutboxStatus & NexusMemorySettings & { link: NexusLinkStatus } {
    return { ...this.settings(), ...this.outbox.status(), link: this.lanes.link(this.now()) };
  }

  // ── read-back ──────────────────────────────────────────────────────────

  private cacheKey(threadId: string, scope: NexusReadScope): string {
    return `${scope}:${threadId}`;
  }

  /** The prompt section for a turn: fetched once per session (thread) and
   * kept for ten minutes, so a busy thread costs Nexus one read, not one per
   * turn. Bounded by `budgetChars` and by a short timeout: a slow Nexus never
   * holds a turn up; it starts without the section, and so do the next ones
   * for a minute (or until Nexus answers something), without waiting. */
  async readBack(input: { bot: MemoryBot; threadId: string; query: string; budgetChars?: number }): Promise<string> {
    const settings = this.settings();
    if (!settings.readBack) return "";
    const route = nexusRouteFor(input.bot, settings.personalConnection);
    if (route.to === "local") return "";
    const scope = this.readScope(input.bot);
    // The person's words, without attachment tags, pasted blocks or secrets.
    const query = scrubSecrets(promptText(input.query));
    const key = this.cacheKey(input.threadId, scope);
    const cached = this.readBackCache.get(key);
    if (cached && this.now() - cached.at < READBACK_TTL_MS) return cached.text;
    const client = this.clientForBot(input.bot);
    const backoff = this.lanes.backoff("interactive");
    if (!client || backoff.readsPausedMs(this.now()) > 0) return cached?.text ?? "";
    try {
      const items = await withTimeout(fetchReadBack(client, { scope, query, timeoutMs: READBACK_TIMEOUT_MS }), READBACK_TIMEOUT_MS);
      const text = formatReadBack(items, input.budgetChars ?? DEFAULT_BUDGET_CHARS);
      this.readBackCache.set(key, { at: this.now(), text });
      if (this.readBackCache.size > 1_000) this.readBackCache.delete(this.readBackCache.keys().next().value!);
      return text;
    } catch (error) {
      // Out of time: the turns right behind this one skip the read (backoff.ts, pauseReads) instead of
      // each waiting again. A bridge that was only still connecting is read again once it is connected.
      if (error instanceof NexusUnavailableError && error.kind === "timeout") backoff.pauseReads(this.now());
      if (error instanceof NexusConnectingError) void this.lanes.raw("interactive")?.settle?.().then(() => backoff.resumeReads(), () => undefined);
      return cached?.text ?? "";
    }
  }

  /** Whatever the last read-back produced for this thread (no network): for
   * the "what the model sees" preview. */
  cachedReadBack(threadId: string, bot: MemoryBot): string {
    return this.readBackCache.get(this.cacheKey(threadId, this.readScope(bot)))?.text ?? "";
  }

  /** A bot asked: search its person's Nexus memories and files, in its scope. */
  async recall(input: { bot: MemoryBot; query: string; kind?: "memories" | "files" | "all"; limit?: number }): Promise<{ memories: unknown[]; files: unknown[] }> {
    const route = this.routeFor(input.bot);
    if (route.to === "local") throw new NexusUnavailableError(localRouteText(route.reason));
    const client = this.clientForBot(input.bot);
    if (!client) throw new NexusUnavailableError("Nexus is not connected on this computer");
    const scope = this.readScope(input.bot);
    const limit = Math.min(Math.max(input.limit ?? 8, 1), 20);
    const kind = input.kind ?? "all";
    const [memories, files] = await Promise.all([
      kind === "files" ? Promise.resolve({ results: [] as unknown[] }) : client.call("memory_search", { query: input.query, scope, limit }),
      kind === "memories" ? Promise.resolve({ files: [] as unknown[] }) : client.call("files_list", { query: input.query, scope, limit }),
    ]);
    return {
      memories: Array.isArray(memories.results) ? memories.results : [],
      files: Array.isArray(files.files) ? files.files : [],
    };
  }

  /** A bot asked to open one Nexus file. Scope-checked: a company bot cannot
   * open the Private Bot's files; the Private Bot opens its own, and work
   * files only when the person lets it read work memories. */
  async openFile(input: { bot: MemoryBot; id: string }): Promise<Record<string, unknown>> {
    const route = this.routeFor(input.bot);
    if (route.to === "local") throw new NexusUnavailableError(localRouteText(route.reason));
    const client = this.clientForBot(input.bot);
    if (!client) throw new NexusUnavailableError("Nexus is not connected on this computer");
    const result = await client.call("files_get", { id: input.id, include_text: true });
    const file = (result.file ?? {}) as { source?: { scope?: string } };
    const fileScope = file.source?.scope === "personal" ? "personal" : "work";
    const readable = this.readScope(input.bot);
    if (readable !== "all" && fileScope !== readable) {
      throw new NexusUnavailableError("That file is not in this bot's memory scope");
    }
    return result;
  }

  /** Read-only Nexus access for the Board of Advisors page: only files_list,
   * files_get and memory_search, work scope, behind the same back-off as everything else. */
  boardReader(): { call(tool: "files_list" | "files_get" | "memory_search", args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> } | null {
    const client = this.getClient();
    if (!client) return null;
    return {
      call: (tool, args, timeoutMs) => {
        if (tool !== "files_list" && tool !== "files_get" && tool !== "memory_search") throw new NexusRejectedError("The board only reads");
        return client.call(tool, { ...args, scope: "work" }, timeoutMs);
      },
    };
  }

  // ── Settings > Memory: view and forget ─────────────────────────────────

  async listItems(scope: NexusScope | "all" = "all"): Promise<{ memories: unknown[]; files: unknown[] }> {
    const client = this.getClient();
    if (!client) throw new NexusUnavailableError("Nexus is not connected on this computer");
    // A Nexus without the files tools (before chibitek/nexus#148 is
    // deployed) still lists memories.
    const [memories, files] = await Promise.allSettled([
      client.call("memory_list", { scope, limit: 50 }),
      client.call("files_list", { scope, limit: 50 }),
    ]);
    if (memories.status === "rejected") throw memories.reason;
    return {
      memories: Array.isArray(memories.value.memories) ? memories.value.memories : [],
      files: files.status === "fulfilled" && Array.isArray(files.value.files) ? files.value.files : [],
    };
  }

  // ── bot settings > Memory ──────────────────────────────────────────────

  /** Where this bot's memory lives right now, and why. */
  botView(bot: MemoryBot): BotMemoryView {
    const settings = this.settings();
    const outbox = this.outbox.status();
    const route = nexusRouteFor(bot, settings.personalConnection);
    let state: BotMemoryState;
    if (route.to === "local") state = route.reason;
    else if (!settings.connected) state = "not_connected";
    else if (!settings.alwaysSave) state = "off";
    else if (bot.hipaa === true || settings.hipaa) state = "hipaa_bot";
    else state = "connected";
    return {
      state,
      scope: scopeForBot(bot),
      hipaaMode: settings.hipaa,
      readBack: settings.readBack,
      pending: outbox.pending,
      lastSentAt: outbox.lastSentAt,
      lastError: outbox.lastError,
    };
  }

  private connectedClient(bot: MemoryBot): { client: NexusToolClient; scope: NexusScope } {
    const view = this.botView(bot);
    if (view.state !== "connected") throw new NexusUnavailableError(`This bot's memory is not saved to Nexus (${view.state})`);
    const client = this.clientForBot(bot);
    if (!client) throw new NexusUnavailableError("Nexus is not connected on this computer");
    return { client, scope: view.scope };
  }

  /** The person's recent Nexus memories in this bot's scope, newest first;
   * with a query, the ones that match it. */
  async botMemories(bot: MemoryBot, query = ""): Promise<BotMemoryItem[]> {
    const { client, scope } = this.connectedClient(bot);
    const q = scrubSecrets(query.trim()).slice(0, 300);
    let rows: unknown[] = [];
    if (q) {
      try {
        const found = await client.call("memory_search", { query: q, scope, limit: 25 });
        rows = (Array.isArray(found.results) ? found.results : []).map((hit) => (hit && typeof hit === "object" && "memory" in hit ? (hit as { memory: unknown }).memory : hit));
      } catch {
        // Search unavailable: filter the recent list instead.
        rows = [];
      }
      if (rows.length === 0) {
        const recent = await client.call("memory_list", { scope, limit: 100 });
        const words = q.toLowerCase().split(/\s+/).filter(Boolean);
        rows = (Array.isArray(recent.memories) ? recent.memories : []).filter((row) => {
          const item = botMemoryItem(row);
          const hay = `${item?.title ?? ""} ${item?.content ?? ""}`.toLowerCase();
          return words.every((word) => hay.includes(word));
        });
      }
    } else {
      const recent = await client.call("memory_list", { scope, limit: 30 });
      rows = Array.isArray(recent.memories) ? recent.memories : [];
    }
    return rows.map(botMemoryItem).filter((item): item is BotMemoryItem => item !== null && item.scope === scope);
  }

  /** The memory, only when it is in this bot's scope. */
  private async scopedMemory(client: NexusToolClient, scope: NexusScope, id: string): Promise<BotMemoryItem> {
    const found = await client.call("memory_get", { id });
    const item = botMemoryItem(found.memory);
    if (!item || item.scope !== scope) throw new NexusRejectedError("That memory is not in this bot's memory scope");
    return item;
  }

  async editBotMemory(bot: MemoryBot, id: string, patch: { title?: string; content?: string }): Promise<BotMemoryItem> {
    const { client, scope } = this.connectedClient(bot);
    await this.scopedMemory(client, scope, id);
    const args: Record<string, unknown> = { id };
    if (patch.title !== undefined) args.title = scrubSecrets(patch.title).slice(0, 300);
    if (patch.content !== undefined) args.content = scrubSecrets(patch.content).slice(0, 20_000);
    await client.call("memory_update", args);
    this.readBackCache.clear();
    return this.scopedMemory(client, scope, id);
  }

  async forgetBotMemory(bot: MemoryBot, id: string): Promise<void> {
    const { client, scope } = this.connectedClient(bot);
    await this.scopedMemory(client, scope, id);
    await client.call("memory_delete", { id });
    this.readBackCache.clear();
  }

  // ── the local MEMORY.md, an offline copy kept in Nexus ─────────────────

  /** Note the bot's local MEMORY.md. When this bot's memory is saved to
   * Nexus, the text (secrets masked) is mirrored to one Nexus memory for the
   * bot, updated in place when it changes; sent on the next flush, and kept
   * pending across restarts while Nexus cannot be reached. */
  noteLocalMemory(bot: MemoryBot, body: string): "queued" | "unchanged" | SkipReason | BotMemoryState {
    const view = this.botView(bot);
    if (view.state !== "connected") return view.state;
    const hash = createHash("sha256").update(body).digest("hex");
    const current = this.notes[bot.id];
    if (current?.hash === hash && current.scope === view.scope) return "unchanged";
    this.notes[bot.id] = { ...(current?.scope === view.scope ? current : {}), hash, scope: view.scope };
    this.notesRetryAt = 0;
    this.saveNotes();
    this.kick(0);
    return "queued";
  }

  private saveNotes(): void {
    try {
      if (!existsSync(dirname(this.notesPath))) mkdirSync(dirname(this.notesPath), { recursive: true });
      writeFileAtomic(this.notesPath, `${JSON.stringify(this.notes)}\n`, { mode: 0o600 });
    } catch (error) {
      this.log(`could not save the local-memory sync state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private unsyncedNotes(): boolean {
    return Boolean(this.deps.localMemory) && Object.values(this.notes).some((note) => note.synced !== note.hash);
  }

  /** Send every changed MEMORY.md. Reads the text at send time. */
  private async syncLocalNotes(client: NexusToolClient): Promise<void> {
    if (this.notesSyncing || !this.deps.localMemory || this.now() < this.notesRetryAt) return;
    this.notesSyncing = true;
    try {
      for (const [botId, note] of Object.entries(this.notes)) {
        if (note.synced === note.hash) continue;
        const local = this.deps.localMemory(botId);
        if (!local) continue;
        const view = this.botView(local.bot);
        if (view.state !== "connected" || view.scope !== note.scope) continue;
        const body = scrubSecrets(local.text).slice(0, LOCAL_NOTE_MAX_CHARS);
        const hash = createHash("sha256").update(local.text).digest("hex");
        const title = `${local.bot.name.slice(0, 120)}: what it keeps in mind`;
        const caller = note.scope === "personal" ? this.signedClient(client) : client;
        try {
          if (note.id) {
            await caller.call("memory_update", { id: note.id, title, content: body || "(empty)" });
          } else {
            const written = await caller.call("memory_write", {
              layer: "long_term",
              title,
              content: body || "(empty)",
              tags: ["atomic", "bot-memory", desktopSurface(this.deps.platform)],
              write_source: {
                surface: desktopSurface(this.deps.platform),
                bot: local.bot.name.slice(0, 120),
                origin_url: `atomic://bot/${encodeURIComponent(botId)}/memory`,
                scope: note.scope,
              },
            });
            if (typeof written.id === "string") note.id = written.id;
          }
          note.hash = hash;
          note.synced = hash;
          this.saveNotes();
        } catch (error) {
          if (error instanceof NexusRejectedError && note.id) {
            // The Nexus copy was forgotten: write a fresh one next time.
            delete note.id;
            this.saveNotes();
          }
          this.notesRetryAt = this.now() + 5 * 60_000;
          if (error instanceof NexusUnavailableError) throw error;
          this.log(`bot memory sync for ${botId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch {
      // unreachable: the outbox drain below reports it
    } finally {
      this.notesSyncing = false;
      // Anything still waiting (Nexus down, the bot no longer saving to
      // Nexus) is tried again later, not in a loop.
      if (this.unsyncedNotes()) this.notesRetryAt = Math.max(this.notesRetryAt, this.now() + 60_000);
    }
  }

  async forget(kind: "memory" | "file", id: string): Promise<void> {
    const client = this.getClient();
    if (!client) throw new NexusUnavailableError("Nexus is not connected on this computer");
    await client.call(kind === "file" ? "files_delete" : "memory_delete", { id });
    this.readBackCache.clear();
  }
}

function localRouteText(_reason: "personal_connection"): string {
  return "This Nexus connection is marked Personal, so only your Private Bot can use it";
}
