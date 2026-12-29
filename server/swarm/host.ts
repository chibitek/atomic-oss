// Where a swarm meets the server. Its parts are ordinary threads of the bot, started through the same turn start any turn
// uses, so a part gets the engine classes, the failover, the spend limit, the approvals and the connections (Mochii, Nexus
// and the rest) of a normal turn. Adapted from milind-soni/OpenMausBot server/host/burst-host.ts (00d2515fb6).
import type { SwarmCardData } from "../../shared/swarm.ts";
import { redactSecretsInText } from "../redact.ts";
import type { BotRecord, Message, Store } from "../store.ts";
import { createSwarmManager, type SwarmTurnOutcome } from "./manager.ts";
import { openSwarmStore, type SwarmRecord } from "./store.ts";

/** How a swarm's turn reports back. A part is quiet: only the merged result is news to the person. */
export interface SwarmTurn {
  part: boolean;
  settle(outcome: { ok: boolean; text: string; replyId?: string }): void;
}

export interface SwarmTurnOptions {
  threadId: string;
  swarm: SwarmTurn;
  peerAsk?: { botId: string; name: string };
  cardContinuation?: true;
  requestMessageId?: string;
  onDispatchError(message: string): void;
}

export interface SwarmHostDeps {
  dataDir: string;
  store: Pick<Store, "bot" | "taskByThread" | "createTask" | "patchTask" | "appendMessage" | "patchMessage" | "setTaskClosedBy">;
  parallel(): number;
  hasRoom(running: number): boolean;
  held(botId: string): boolean;
  /** Throws when the workspace is at its spend limit. */
  assertWithinBudget(): void;
  startTurn(botId: string, text: string, opts: SwarmTurnOptions): Promise<unknown>;
  stop(botId: string, threadId: string): void;
  threadBusy(botId: string, threadId: string): boolean;
  /** What the parent chat passes on to a part's thread: an engine or level the person picked there, and who asked. */
  inherit(bot: BotRecord, fromThreadId: string, toThreadId: string): void;
  /** The person's message this card answers. */
  requestSource(threadId: string, messageId: string): string | undefined;
  /** The parts came back unmerged: tell the person, as a finished turn would. */
  announce(bot: BotRecord, threadId: string, text: string): void;
}

function cardLine({ phase, total, counts }: SwarmCardData): string {
  if (phase === "preview") return `Swarm ready: ${total} parts. Press Run on its card to start.`;
  if (phase === "running") return `Swarm running: ${counts.done} of ${total} done, ${counts.failed} failed.`;
  if (phase === "merging") return "Swarm finished: writing one result.";
  if (phase === "cancelled") return `Swarm cancelled: ${counts.done} of ${total} done.`;
  return `Swarm finished: ${counts.done} of ${total} done, ${counts.failed} failed.`;
}

/** A turn that ended well but wrote nothing carries a stand-in text and no reply. */
const outcomeOf = ({ ok, text, replyId }: { ok: boolean; text: string; replyId?: string }): SwarmTurnOutcome =>
  ok && !replyId ? { ok: false, text: "It ended without a result." } : { ok, text };

export function createSwarmHost(deps: SwarmHostDeps) {
  const { store } = deps;
  const start = (swarm: SwarmRecord, threadId: string, text: string, part: boolean, done: (outcome: SwarmTurnOutcome) => void) => {
    const bot = store.bot(swarm.botId);
    if (!bot) return Promise.reject(new Error("The bot is no longer here."));
    return deps.startTurn(bot.id, text, {
      threadId, swarm: { part, settle: (outcome) => { done(outcomeOf(outcome)); } },
      ...(part ? { peerAsk: { botId: bot.id, name: bot.name } }
        : { cardContinuation: true as const, requestMessageId: swarm.cardMessageId && deps.requestSource(threadId, swarm.cardMessageId) }),
      onDispatchError: (message) => { done({ ok: false, text: message, unstarted: true }); },
    }).then(() => undefined);
  };
  return createSwarmManager({
    store: openSwarmStore(deps.dataDir),
    parallel: deps.parallel,
    hasRoom: deps.hasRoom,
    held: deps.held,
    blocked() {
      try { deps.assertWithinBudget(); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
    },
    openThread(swarm, part) {
      const bot = store.bot(swarm.botId);
      const task = bot && store.createTask(bot.id, part.title, false, undefined, { botId: bot.id, name: bot.name, at: Date.now() });
      if (!bot || !task) return null;
      deps.inherit(bot, swarm.threadId, task.threadId);
      return task.threadId;
    },
    startPart: (swarm, part, text, done) => start(swarm, part.threadId, text, true, done),
    partDone(swarm, threadId) {
      const bot = store.bot(swarm.botId);
      if (bot) store.setTaskClosedBy(bot.id, threadId, { botId: bot.id, name: bot.name, at: Date.now() });
    },
    stopThread: (swarm, threadId) => { deps.stop(swarm.botId, threadId); },
    async startMerge(swarm, text, done) {
      if (!store.taskByThread(swarm.botId, swarm.threadId)) throw new Error("The chat is no longer here.");
      if (deps.threadBusy(swarm.botId, swarm.threadId)) return false;
      await start(swarm, swarm.threadId, text(), false, done);
      return true;
    },
    draw(swarm, card) {
      const bot = store.bot(swarm.botId);
      const text = cardLine(card);
      if (swarm.cardMessageId) { store.patchMessage(swarm.threadId, swarm.cardMessageId, { text, swarm: card }); return swarm.cardMessageId; }
      return store.appendMessage(swarm.threadId, { role: "bot", kind: "text", text, swarm: card, ...(bot ? { from: { botId: bot.id, name: bot.name, color: bot.color } } : {}) } as Omit<Message, "id" | "at">).id;
    },
    postParts(swarm, parts) {
      const bot = store.bot(swarm.botId);
      if (!bot || !store.taskByThread(bot.id, swarm.threadId)) return;
      const body = parts.map((part) => part.status === "done" ? `**${part.title}**\n\n${part.result ?? ""}` : `**${part.title}**: did not finish (${part.error ?? "no reason given"})`).join("\n\n");
      const text = redactSecretsInText(`The parts of this swarm, as they came: ${swarm.task}\n\n${body}`);
      store.appendMessage(swarm.threadId, { role: "bot", kind: "text", text });
      store.patchTask(bot.id, swarm.threadId, { unread: true });
      deps.announce(bot, swarm.threadId, text);
    },
  });
}
