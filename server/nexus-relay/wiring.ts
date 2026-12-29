import {
  isRelayWakePolicy,
  MAX_RELAY_MAX_HOPS,
  MIN_RELAY_MAX_HOPS,
  normalizeRelayMaxHops,
  type RelayBotWire,
} from "../../shared/nexus-relay.ts";
import { isPersonalBot } from "../../shared/personal-bot.ts";
import type { NexusToolClient } from "../nexus-memory/client.ts";
import { buildNotification, type Notification } from "../notify.ts";
import { requestRelayApproval, type ApprovalBus } from "../peer-approval.ts";
import type { BotRecord, Message, Store } from "../store.ts";
import { createNexusRelayClient, type NexusRelayClient } from "./client.ts";
import { relayProvenanceOf } from "./prompt.ts";
import { NexusRelayService } from "./service.ts";

export function validateRelayBotPatch(
  body: Record<string, unknown>,
  patch: Partial<RelayBotWire>,
): string | null {
  if (body.relayEnabled !== undefined) {
    if (typeof body.relayEnabled !== "boolean") return "relayEnabled must be true or false";
    patch.relayEnabled = body.relayEnabled;
  }
  if (body.relayWakePolicy !== undefined) {
    if (!isRelayWakePolicy(body.relayWakePolicy)) return "relayWakePolicy must be auto-wake, queue, or ask-first";
    patch.relayWakePolicy = body.relayWakePolicy;
  }
  if (body.relayMaxHops !== undefined) {
    if (
      typeof body.relayMaxHops !== "number" ||
      !Number.isInteger(body.relayMaxHops) ||
      body.relayMaxHops < MIN_RELAY_MAX_HOPS ||
      body.relayMaxHops > MAX_RELAY_MAX_HOPS
    ) {
      return `relayMaxHops must be an integer between ${MIN_RELAY_MAX_HOPS} and ${MAX_RELAY_MAX_HOPS}`;
    }
    patch.relayMaxHops = body.relayMaxHops;
  }
  if (body.relayHomeInstallId !== undefined) {
    if (body.relayHomeInstallId === null || body.relayHomeInstallId === "") {
      patch.relayHomeInstallId = undefined;
    } else if (typeof body.relayHomeInstallId !== "string" || body.relayHomeInstallId.trim().length > 128) {
      return "relayHomeInstallId must be a non-empty string or null";
    } else {
      patch.relayHomeInstallId = body.relayHomeInstallId.trim();
    }
  }
  return null;
}

export interface AtomicRelayWiringDeps {
  dataDir: string;
  store: Store;
  approvalBus: ApprovalBus;
  getNexusClient: () => NexusToolClient | null;
  binding: NonNullable<ConstructorParameters<typeof NexusRelayService>[0]["binding"]>;
  broadcast: (payload: Record<string, unknown>) => void;
  notify: (notification: Notification | null) => void;
  isThreadBusy: (botId: string, threadId: string) => boolean;
  isAtCapacity: (botId: string) => boolean;
  queueSteered: (botId: string, threadId: string, text: string, opts: { reason?: "capacity"; unattended: true; commsDepth: number }) => void;
  startTurn: (botId: string, text: string, opts: { threadId: string; unattended: true; commsDepth: number }) => Promise<unknown>;
}

export function startAtomicNexusRelay(deps: AtomicRelayWiringDeps): {
  service: NexusRelayService;
  client: NexusRelayClient;
} {
  let service: NexusRelayService | null = null;
  const client = createNexusRelayClient({
    getClient: deps.getNexusClient,
    onAfterSend: () => { void service?.triggerPoll("after-send"); },
  });
  service = new NexusRelayService({
    dataDir: deps.dataDir,
    client,
    binding: deps.binding,
    listBots: () => deps.store.bots.filter((bot) => !isPersonalBot(bot)),
    dispatchTurn: async (relayBot, prompt, _message, { commsDepth }) => {
      const bot = deps.store.bot(relayBot.id);
      if (!bot) return { persisted: false, mode: "queued" };
      const threadId = bot.threadId;
      const reason = deps.isAtCapacity(bot.id) ? "capacity" as const : undefined;
      if (reason || deps.isThreadBusy(bot.id, threadId)) {
        deps.queueSteered(bot.id, threadId, prompt, { reason, unattended: true, commsDepth });
        return { persisted: true, mode: "queued" };
      }
      await deps.startTurn(bot.id, prompt, { threadId, unattended: true, commsDepth });
      return { persisted: true, mode: "started" };
    },
    postQueued: (relayBot, text, message) => {
      const bot = deps.store.bot(relayBot.id);
      if (!bot) return;
      const appended: Message = deps.store.appendMessage(bot.threadId, { role: "bot", kind: "text", text });
      deps.broadcast({ kind: "message", botId: bot.id, threadId: bot.threadId, message: appended });
      deps.notify(buildNotification("done", bot, bot.threadId, `Relay from ${relayProvenanceOf(message).fromBot}: ${message.body.slice(0, 140)}`));
    },
    requestApproval: (relayBot, message, preview) => {
      const bot: BotRecord | null = deps.store.bot(relayBot.id);
      if (!bot) return Promise.resolve("cancelled");
      const prov = relayProvenanceOf(message);
      return requestRelayApproval(deps.approvalBus, bot, bot.threadId, {
        fromBot: prov.fromBot,
        originHarness: prov.originHarness,
        preview,
        hopCount: prov.hopCount,
        maxHops: normalizeRelayMaxHops(bot.relayMaxHops),
      });
    },
  });
  service.start();
  return { service, client };
}
