import {
  DEFAULT_RELAY_WAKE_POLICY,
  normalizeRelayMaxHops,
  type NexusRelayStatus,
  type RelayWakePolicy,
} from "../../shared/nexus-relay.ts";
import type { PeerApprovalOutcome } from "../peer-approval.ts";
import type { NexusRelayClient } from "./client.ts";
import {
  isRelayAckRefusalReason,
  type RelayAckRefusalReason,
  type RelayAckResultEntry,
  type RelayAckStatusInput,
  type RelayExtendLease,
  type RelayInboxMessage,
  type RelaySendInput,
} from "./contract.ts";
import { loadOrCreateInstallId } from "./install-id.ts";
import { buildRelayTurnPrompt, formatQueuedRelayPost } from "./prompt.ts";
import { RelayRateLimiter, type RelayRateLimitOptions } from "./rate-limit.ts";
import { RelayStateStore } from "./state.ts";

export interface RelayBotConfig {
  id: string;
  name: string;
  threadId: string;
  relayEnabled?: boolean;
  relayWakePolicy?: RelayWakePolicy;
  relayMaxHops?: number;
  relayHomeInstallId?: string;
}

export interface RelayDispatchResult {
  /** True only after local persistence (turn started, queued, or posted). */
  persisted: boolean;
  mode: "started" | "queued";
}

export interface NexusRelayServiceOptions {
  dataDir: string;
  /** Override installId in tests; defaults to loadOrCreateInstallId(dataDir). */
  installId?: string;
  client: NexusRelayClient;
  listBots: () => readonly RelayBotConfig[];
  binding?: {
    scope: () => string | null;
    supportsKeyedRegistration: () => Promise<boolean>;
  };
  /** Start or queue a turn for the target bot at commsDepth >= 1. */
  dispatchTurn: (bot: RelayBotConfig, prompt: string, message: RelayInboxMessage, opts: { commsDepth: number }) => Promise<RelayDispatchResult>;
  /** Post a message into the bot's thread without starting a turn, and notify the user. */
  postQueued: (bot: RelayBotConfig, text: string, message: RelayInboxMessage) => Promise<void> | void;
  /** Ask the user to approve waking this bot for an ask-first relay message. */
  requestApproval: (bot: RelayBotConfig, message: RelayInboxMessage, preview: string) => Promise<PeerApprovalOutcome>;
  /** Poll intervals (defaults: 15s active, 60s idle after 3 empty polls). */
  activePollMs?: number;
  idlePollMs?: number;
  idleAfterEmptyPolls?: number;
  leaseTtlSeconds?: number;
  rateLimit?: RelayRateLimitOptions;
  now?: () => number;
  log?: (msg: string) => void;
  onAckRefused?: (botId: string, entry: RelayAckResultEntry, reason: RelayAckRefusalReason | string) => void;
}

const DEFAULT_ACTIVE_POLL_MS = 15_000;
const DEFAULT_IDLE_POLL_MS = 60_000;
const DEFAULT_IDLE_AFTER_EMPTY_POLLS = 3;
const DEFAULT_LEASE_TTL_SECONDS = 120;

const BLOCKED_DELIVERY_STATES = new Set([
  "held",
  "paused",
  "awaiting_approval",
  "denied",
  "rejected",
  "expired",
  "acked",
]);

const BLOCKED_APPROVAL_STATUSES = new Set([
  "pending",
  "awaiting_approval",
  "denied",
  "rejected",
]);

const BLOCKED_STATUSES = new Set([
  "held",
  "paused",
  "awaiting_approval",
  "denied",
  "rejected",
  "acked",
  "handled",
]);

export function isBotEligibleOnInstall(bot: RelayBotConfig, installId: string): boolean {
  if (bot.relayEnabled !== true) return false;
  const home = bot.relayHomeInstallId?.trim();
  if (home && home.toLowerCase() !== installId.toLowerCase()) return false;
  return true;
}

export function isMessageDispatchable(
  message: RelayInboxMessage,
  bot: RelayBotConfig,
  installId: string,
): { ok: true; claimToken: string } | { ok: false; reason: string } {
  if (!isBotEligibleOnInstall(bot, installId)) {
    return { ok: false, reason: "bot_not_eligible" };
  }
  if (message.deliverable !== true) {
    return { ok: false, reason: "not_deliverable" };
  }
  if (message.hold_reason && message.hold_reason.trim().length > 0) {
    return { ok: false, reason: `held:${message.hold_reason}` };
  }
  const deliveryState = message.delivery_state?.toLowerCase();
  if (deliveryState && BLOCKED_DELIVERY_STATES.has(deliveryState)) {
    return { ok: false, reason: `delivery_state:${deliveryState}` };
  }
  const approvalStatus = message.approval_status?.toLowerCase();
  if (approvalStatus && BLOCKED_APPROVAL_STATUSES.has(approvalStatus)) {
    return { ok: false, reason: `approval_status:${approvalStatus}` };
  }
  const status = message.status?.toLowerCase();
  if (status && BLOCKED_STATUSES.has(status)) {
    return { ok: false, reason: `status:${status}` };
  }
  const ackStatus = message.ack_status?.toLowerCase();
  if (ackStatus === "acked" || ackStatus === "handled") {
    return { ok: false, reason: `ack_status:${ackStatus}` };
  }
  if (!message.claimed_by_install_id || message.claimed_by_install_id.toLowerCase() !== installId.toLowerCase()) {
    return { ok: false, reason: "not_claimed_by_this_install" };
  }
  if (!message.claim_token || message.claim_token.trim().length === 0) {
    return { ok: false, reason: "missing_claim_token" };
  }
  return { ok: true, claimToken: message.claim_token };
}

export class NexusRelayService {
  readonly installId: string;
  readonly state: RelayStateStore;
  private readonly opts: NexusRelayServiceOptions;
  private readonly rateLimiter: RelayRateLimiter;
  private readonly activePollMs: number;
  private readonly idlePollMs: number;
  private readonly idleAfterEmptyPolls: number;
  private readonly leaseTtlSeconds: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  private readonly ready = new Map<string, { scope: string; nexusId: string; name: string; enabled: boolean }>();
  private generation = 0;
  private started = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private currentIntervalMs: number | null = null;
  private consecutiveEmptyPolls = 0;
  private pollInFlight: Promise<void> | null = null;
  private repollRequested = false;
  private lastPollAt: number | null = null;
  private lastError: string | null = null;

  /** In-flight messages (e.g., waiting on ask-first approval or long turn)
   * keyed by "<botId>:<messageId>". Included in extend_leases on subsequent polls
   * and skipped from duplicate in-process dispatch. */
  private readonly inFlight = new Map<string, { botId: string; messageId: string; claimToken: string }>();

  constructor(opts: NexusRelayServiceOptions) {
    this.opts = opts;
    this.installId = opts.installId ?? loadOrCreateInstallId(opts.dataDir);
    this.state = new RelayStateStore(opts.dataDir);
    this.rateLimiter = new RelayRateLimiter(opts.rateLimit);
    this.activePollMs = opts.activePollMs ?? DEFAULT_ACTIVE_POLL_MS;
    this.idlePollMs = opts.idlePollMs ?? DEFAULT_IDLE_POLL_MS;
    this.idleAfterEmptyPolls = opts.idleAfterEmptyPolls ?? DEFAULT_IDLE_AFTER_EMPTY_POLLS;
    this.leaseTtlSeconds = opts.leaseTtlSeconds ?? DEFAULT_LEASE_TTL_SECONDS;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? ((msg) => console.info(`[nexus-relay] ${msg}`));
  }

  eligibleBots(): RelayBotConfig[] {
    return this.opts.listBots().filter((bot) => isBotEligibleOnInstall(bot, this.installId));
  }

  private currentBot(id: string): RelayBotConfig | undefined {
    return this.opts.listBots().find((bot) => bot.id === id);
  }

  invalidateBindings(): void {
    this.generation += 1;
    this.ready.clear();
    void this.triggerPoll("manual");
  }

  verifiedId(id: string): string | undefined {
    const ready = this.ready.get(id);
    const bot = this.currentBot(id);
    if (!ready?.enabled || !bot || !isBotEligibleOnInstall(bot, this.installId) || bot.name !== ready.name) return;
    if (ready.scope === this.opts.binding?.scope()) return ready.nexusId;
  }

  async send(input: RelaySendInput) {
    const nexusId = this.verifiedId(input.from_bot);
    if (!nexusId || input.scope === "personal" || input.private_proof !== undefined) {
      throw new Error("Relay send requires a verified, enabled work bot under the current Nexus account");
    }
    return this.opts.client.send({ ...input, from_bot: nexusId, scope: "work" });
  }

  private syncCandidates(): RelayBotConfig[] {
    return this.opts.listBots().filter((bot) => isBotEligibleOnInstall(bot, this.installId) || (
      this.opts.binding && bot.relayEnabled === false && this.state.getBinding(bot.id) &&
      this.ready.get(bot.id)?.enabled !== false && isBotEligibleOnInstall({ ...bot, relayEnabled: true }, this.installId)
    ));
  }

  private async syncBinding(bot: RelayBotConfig): Promise<string> {
    const binding = this.opts.binding;
    if (!binding) return bot.id;
    const scope = binding.scope();
    const stored = this.state.getBinding(bot.id);
    const prior = this.ready.get(bot.id);
    const enabled = bot.relayEnabled === true;
    this.ready.delete(bot.id);
    if (!scope || (stored && stored.scope !== scope)) throw new Error("Relay account or work scope changed; no Nexus bot was used");
    const generation = this.generation;
    const check = () => {
      const current = this.currentBot(bot.id);
      if (this.generation !== generation || binding.scope() !== scope || !current || current.name !== bot.name ||
        current.relayEnabled !== bot.relayEnabled || current.relayHomeInstallId !== bot.relayHomeInstallId) {
        throw new Error("Relay account, work scope, or bot settings changed during registration");
      }
    };
    const key = bot.id.toLowerCase();
    let nexusId: string;
    if (prior?.scope === scope && prior.name === bot.name) {
      nexusId = prior.nexusId;
    } else {
      const supported = await binding.supportsKeyedRegistration();
      check();
      if (!supported) throw new Error("Nexus does not advertise keyed Relay registration; no registration attempted");
      const result = await this.opts.client.listBots({ register: {
        display_name: bot.name, client_bot_key: key, harness_type: "atomic", wake_mode: "ws_sse", privacy_scope: "work",
      } });
      check();
      if (!result.success || result.registered?.client_bot_key !== key) {
        throw new Error(result.error === "register_conflict" ? "Nexus Relay registration conflicts with an existing bot" : "Nexus Relay did not return matching registration proof");
      }
      nexusId = result.registered.bot_id;
      if (stored && stored.nexusId !== nexusId) throw new Error("Nexus Relay returned a different ID for this bot; no binding was changed");
      if (!stored) this.state.setBinding(bot.id, { scope, nexusId });
    }
    check();
    if (prior?.enabled !== enabled) {
      const result = await this.opts.client.listBots({ set_relay_enabled: { bot_id: nexusId, enabled } });
      check();
      if (!result.success || result.toggled?.bot_id !== nexusId || result.toggled.relay_enabled !== enabled) {
        throw new Error("Nexus did not confirm the Relay switch change");
      }
    }
    this.ready.set(bot.id, { scope, nexusId, name: bot.name, enabled });
    return nexusId;
  }

  status(): NexusRelayStatus {
    const enabled = this.eligibleBots();
    return {
      installId: this.installId,
      active: this.started && enabled.length > 0,
      pollingIntervalMs: this.currentIntervalMs,
      enabledBotIds: enabled.map((b) => b.id),
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.refreshSchedule();
  }

  stop(): void {
    this.started = false;
    this.clearTimer();
    this.currentIntervalMs = null;
  }

  /** Recompute polling schedule (call after bot relay settings change).
   * Schedules zero timers when no local bot is relay-enabled for this install. */
  refreshSchedule(): void {
    if (!this.started) return;
    const bots = this.syncCandidates();
    if (bots.length === 0) {
      this.clearTimer();
      this.currentIntervalMs = null;
      this.consecutiveEmptyPolls = 0;
      return;
    }
    const interval = this.consecutiveEmptyPolls >= this.idleAfterEmptyPolls
      ? this.idlePollMs
      : this.activePollMs;
    this.scheduleNext(interval);
  }

  /** Trigger an immediate poll (e.g., on macOS wake or right after relay_send). */
  triggerPoll(reason: "wake" | "after-send" | "manual" = "manual"): Promise<void> {
    if (!this.started) return Promise.resolve();
    const bots = this.syncCandidates();
    if (bots.length === 0) {
      this.clearTimer();
      this.currentIntervalMs = null;
      return Promise.resolve();
    }
    this.consecutiveEmptyPolls = 0;
    this.clearTimer();
    if (this.pollInFlight) {
      this.repollRequested = true;
      return this.pollInFlight;
    }
    this.log(`immediate poll triggered (${reason})`);
    return this.runPollCycle();
  }

  /** Execute one poll cycle across all relay-enabled bots on this install. */
  async pollOnce(): Promise<{ polledBots: number; messagesSeen: number; messagesDispatched: number }> {
    const bots = this.syncCandidates();
    if (bots.length === 0) {
      this.currentIntervalMs = null;
      return { polledBots: 0, messagesSeen: 0, messagesDispatched: 0 };
    }

    let messagesSeen = 0;
    let messagesDispatched = 0;
    this.lastPollAt = this.now();

    this.lastError = null;
    for (const bot of bots) {
      try {
        const nexusId = await this.syncBinding(bot);
        if (!isBotEligibleOnInstall(bot, this.installId)) continue;
        if (this.opts.binding && this.verifiedId(bot.id) !== nexusId) continue;
        const result = await this.pollBot(bot, nexusId);
        messagesSeen += result.seen;
        messagesDispatched += result.dispatched;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.lastError = detail;
        this.log(`poll failed for bot ${bot.id}: ${detail}`);
      }
    }

    if (messagesSeen > 0 || this.inFlight.size > 0) {
      this.consecutiveEmptyPolls = 0;
    } else {
      this.consecutiveEmptyPolls += 1;
    }

    return { polledBots: bots.length, messagesSeen, messagesDispatched };
  }

  private async runPollCycle(): Promise<void> {
    if (this.pollInFlight) return this.pollInFlight;
    this.pollInFlight = (async () => {
      try {
        await this.pollOnce();
      } finally {
        this.pollInFlight = null;
        if (this.started) {
          if (this.repollRequested) {
            this.repollRequested = false;
            void this.runPollCycle();
          } else {
            this.refreshSchedule();
          }
        }
      }
    })();
    return this.pollInFlight;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(intervalMs: number): void {
    this.clearTimer();
    this.currentIntervalMs = intervalMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runPollCycle();
    }, intervalMs);
    this.timer.unref?.();
  }

  private activeLeasesForBot(botId: string): RelayExtendLease[] {
    const leases: RelayExtendLease[] = [];
    for (const entry of this.inFlight.values()) {
      if (entry.botId === botId) {
        leases.push({ message_id: entry.messageId, claim_token: entry.claimToken });
      }
    }
    return leases;
  }

  private async pollBot(bot: RelayBotConfig, nexusId: string): Promise<{ seen: number; dispatched: number }> {
    const generation = this.generation;
    const stillBound = () => !this.opts.binding || (generation === this.generation && this.verifiedId(bot.id) === nexusId);
    const cursor = this.state.getCursor(bot.id);
    const extendLeases = this.activeLeasesForBot(bot.id);
    const inbox = await this.opts.client.inbox({
      bot_id: nexusId,
      install_id: this.installId,
      ...(cursor !== undefined ? { cursor } : {}),
      claim: true,
      lease_ttl_seconds: this.leaseTtlSeconds,
      ...(extendLeases.length > 0 ? { extend_leases: extendLeases } : {}),
    });

    if (!stillBound()) throw new Error("Relay account or bot scope changed during inbox polling");
    if (!inbox.success || inbox.bot_id !== nexusId) throw new Error("Nexus did not confirm the Relay inbox identity");
    // Cursor and claims are strictly separate: advancing cursor never counts as handling.
    if (inbox.next_cursor !== null && inbox.next_cursor !== undefined) {
      this.state.setCursor(bot.id, inbox.next_cursor);
    }

    let dispatched = 0;
    for (const message of inbox.messages) {
      if (!stillBound()) break;
      if (this.opts.binding && message.scope !== "work") continue;
      const ok = await this.handleInboxMessage(bot, message, stillBound);
      if (ok) dispatched += 1;
    }
    return { seen: inbox.messages.length, dispatched };
  }

  private async handleInboxMessage(bot: RelayBotConfig, message: RelayInboxMessage, stillBound: () => boolean): Promise<boolean> {
    const eligibility = isMessageDispatchable(message, bot, this.installId);
    if (!eligibility.ok) {
      return false;
    }
    const { claimToken } = eligibility;
    const flightKey = `${bot.id}:${message.message_id}`;

    // Already in-flight on this process (e.g., awaiting ask-first approval or long turn).
    if (this.inFlight.has(flightKey)) {
      return false;
    }

    // Local deduplication: if we already persisted this message before a restart/crash,
    // do not re-dispatch — just ack cleanly to release the lease.
    if (this.state.isHandled(bot.id, message.message_id)) {
      if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "handled", "already_handled_locally");
      return false;
    }

    // Loop breaker: refuse before dispatch when hop_count >= bot.relayMaxHops (default 5).
    const maxHops = normalizeRelayMaxHops(bot.relayMaxHops);
    if (message.hop_count >= maxHops) {
      this.log(`loop breaker tripped for bot ${bot.id} message ${message.message_id} (hop ${message.hop_count} >= ${maxHops})`);
      const notice = formatQueuedRelayPost(message, {
        maxHops,
        note: `Paused by loop breaker: reached ${message.hop_count}/${maxHops} bot-to-bot hops without human action.`,
      });
      await this.opts.postQueued(bot, notice, message);
      this.state.markHandled(bot.id, message.message_id, this.now());
      if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "failed", `loop_breaker:hop_${message.hop_count}_max_${maxHops}`);
      return false;
    }

    // Per-bot & per-thread rate limits (default 10/min). Leave unacked for a later poll when limited.
    const rate = this.rateLimiter.checkAndRecord(bot.id, message.thread_id, this.now());
    if (!rate.allowed) {
      this.log(`rate-limited (${rate.scope}) for bot ${bot.id} thread ${message.thread_id}; retry in ${rate.retryAfterMs}ms`);
      return false;
    }

    const policy: RelayWakePolicy = bot.relayWakePolicy ?? DEFAULT_RELAY_WAKE_POLICY;

    if (policy === "queue") {
      const post = formatQueuedRelayPost(message, { maxHops });
      await this.opts.postQueued(bot, post, message);
      this.state.markHandled(bot.id, message.message_id, this.now());
      if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "read");
      return true;
    }

    // Nexus already decided relay delivery; this does not authorize any actions during the turn.
    const nexusDecided = message.scope === "work" && message.status === "claimed" &&
      message.delivery_state === "claimed" &&
      message.approval_status === "approved";
    if (policy === "auto-wake" || nexusDecided) {
      this.inFlight.set(flightKey, { botId: bot.id, messageId: message.message_id, claimToken });
      try {
        const prompt = buildRelayTurnPrompt(message, { maxHops });
        const result = await this.opts.dispatchTurn(bot, prompt, message, { commsDepth: 1 });
        if (!result.persisted) {
          return false;
        }
        this.state.markHandled(bot.id, message.message_id, this.now());
        if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "handled");
        return true;
      } finally {
        this.inFlight.delete(flightKey);
      }
    }

    // policy === "ask-first": surface human approval card; extend lease while pending.
    // Do not block the poll loop for other messages/bots while waiting on human approval.
    this.inFlight.set(flightKey, { botId: bot.id, messageId: message.message_id, claimToken });
    const preview = formatQueuedRelayPost(message, { maxHops });
    void this.runAskFirstFlow(bot, message, claimToken, maxHops, preview, flightKey, stillBound);
    return true;
  }

  private async runAskFirstFlow(
    bot: RelayBotConfig,
    message: RelayInboxMessage,
    claimToken: string,
    maxHops: number,
    preview: string,
    flightKey: string,
    stillBound: () => boolean,
  ): Promise<void> {
    try {
      const outcome = await this.opts.requestApproval(bot, message, preview);
      if (!stillBound()) return;
      if (outcome === "allow") {
        const prompt = buildRelayTurnPrompt(message, { maxHops });
        const result = await this.opts.dispatchTurn(bot, prompt, message, { commsDepth: 1 });
        if (!result.persisted) return;
        this.state.markHandled(bot.id, message.message_id, this.now());
        if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "handled");
        return;
      }

      // Denied, expired, or cancelled: leave queued (post without waking).
      const note = outcome === "deny"
        ? "Wake denied by user; message left queued without starting a turn."
        : "Wake approval timed out without an answer; message left queued without starting a turn.";
      await this.opts.postQueued(bot, formatQueuedRelayPost(message, { maxHops, note }), message);
      this.state.markHandled(bot.id, message.message_id, this.now());
      if (stillBound()) await this.ackSafely(bot.id, message.message_id, claimToken, "read", `ask_first_${outcome}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`ask-first flow failed for bot ${bot.id} message ${message.message_id}: ${detail}`);
    } finally {
      this.inFlight.delete(flightKey);
    }
  }

  private async ackSafely(
    botId: string,
    messageId: string,
    claimToken: string,
    status: RelayAckStatusInput,
    note?: string,
  ): Promise<void> {
    try {
      const nexusId = this.opts.binding ? this.verifiedId(botId) : botId;
      if (!nexusId) return;
      const response = await this.opts.client.ack({
        bot_id: nexusId,
        install_id: this.installId,
        message_id: messageId,
        claim_token: claimToken,
        status,
        ...(note ? { note } : {}),
      });
      for (const entry of response.results) {
        if (entry.result === "refused") {
          const reason = entry.reason ?? "unknown";
          const known = isRelayAckRefusalReason(reason);
          this.log(`relay_ack refused for bot ${botId} message ${entry.message_id}: ${reason}${known ? "" : " (unrecognized)"}`);
          this.opts.onAckRefused?.(botId, entry, reason);
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`relay_ack failed for bot ${botId} message ${messageId}: ${detail}`);
    }
  }
}
