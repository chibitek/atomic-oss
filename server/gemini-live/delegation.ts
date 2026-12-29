// Server-side turn tracker and bot delegation bridge for Gemini Live voice mode.
// Keeps server/index.ts compact while routing delegate_to_bot(request) into the
// active bot's normal harness turn (preserving Claude, Codex, Gemini CLI, MCP,
// Vault, computer use, class routing, quota fallback, and all safety/deny rules).
import type { BotDelegationResult } from "../routes/gemini-live.ts";

export interface BotMessageRecord {
  role: string;
  kind: string;
  at: number;
  text?: string;
}

export interface DelegationHostDeps {
  getBot(id: string): { id: string; name: string; threadId: string } | null | undefined;
  messagesFor(threadId: string): BotMessageRecord[];
  startTurn(
    botId: string,
    prompt: string,
    options: { threadId: string; trigger: { kind: "owner" }; onDispatchError: (message: string) => void },
  ): Promise<unknown>;
  interruptDirectThread(botId: string, threadId: string): Promise<unknown>;
}

export class GeminiLiveTurnTracker {
  private readonly waiters = new Map<string, Set<(ok: boolean) => void>>();

  settle(threadId: string, ok: boolean): void {
    const set = this.waiters.get(threadId);
    if (!set) return;
    this.waiters.delete(threadId);
    for (const cb of set) cb(ok);
  }

  async runBotTurn(
    host: DelegationHostDeps,
    input: { botId: string; request: string; threadId?: string },
  ): Promise<BotDelegationResult> {
    const bot = host.getBot(input.botId);
    if (!bot) throw new Error("Unknown bot");
    const threadId = input.threadId ?? bot.threadId;
    const startedAt = Date.now();
    let failedToStart: string | undefined;
    let resolveSettled: ((ok: boolean) => void) | null = null;
    const settled = new Promise<boolean>((resolve) => {
      resolveSettled = resolve;
    });
    const waiter = (ok: boolean) => resolveSettled?.(ok);
    let set = this.waiters.get(threadId);
    if (!set) {
      set = new Set();
      this.waiters.set(threadId, set);
    }
    set.add(waiter);
    try {
      await host.startTurn(bot.id, input.request, {
        threadId,
        trigger: { kind: "owner" },
        onDispatchError: (message) => {
          failedToStart = message;
          waiter(false);
        },
      });
    } catch (error) {
      this.waiters.get(threadId)?.delete(waiter);
      throw error;
    }
    await settled;
    this.waiters.get(threadId)?.delete(waiter);
    if (failedToStart) throw new Error(failedToStart);
    const reply =
      host
        .messagesFor(threadId)
        .filter((m) => m.role === "bot" && m.kind === "text" && m.at >= startedAt && m.text)
        .at(-1)?.text ?? "";
    return { reply, threadId };
  }

  async interruptBot(host: DelegationHostDeps, botId: string): Promise<void> {
    const bot = host.getBot(botId);
    if (!bot) return;
    await host.interruptDirectThread(bot.id, bot.threadId);
  }
}
