import { useState } from "react";
import { olderDisposition, readyQueue, readyStatus } from "../../shared/ready-queue";
import { badgeText } from "../../shared/badge-count";
import { BellDot, CircleAlert, Clock3, Loader2 } from "lucide-react";
import { api, useStore, type Bot, type Task } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { orderedThreadList } from "./SidebarThreadRow";
import type { SidebarDensity } from "@/lib/sidebar-preferences";

/** Attention is not history browsing: idle conversations never enter this list.
 * Read the sibling's own status, not the bot's aggregate busy/waiting flags. */
export function sidebarBotActivityTasks(bot: Bot, queued: Record<string, unknown[]>): Array<Task & { queued: boolean }> {
  const tasks = bot.tasks ?? [{
    threadId: bot.threadId, title: t("task.newShort"), createdAt: 0,
    busy: bot.busy, activity: bot.activity, unread: bot.unread,
  }];
  return tasks.map((task) => ({ ...task, queued: Boolean(queued[task.threadId]?.length) }))
    // Routine runs are reachable through their run receipt, never a menu.
    .filter((task) => !task.routineRunId)
    .filter((task) => task.activity === "waiting-on-you" || task.activity === "working" || task.busy || task.queued || task.unread);
}

/** What stays reachable when the thread tree is folded away: anything that
 * needs the person, plus a pin, in pin-then-update order. The bell does not
 * use this — it stays on attention order. */
export function threadsWhenTreeHidden(bot: Bot, queued: Record<string, unknown[]>) {
  const attention = sidebarBotActivityTasks(bot, queued);
  const seen = new Set(attention.map((task) => task.threadId));
  const pinned = (bot.tasks ?? [])
    .filter((task) => task.pinned === true && !task.routineRunId && !seen.has(task.threadId))
    .map((task) => ({ ...task, queued: Boolean(queued[task.threadId]?.length) }));
  return orderedThreadList([...attention, ...pinned]);
}

/** One thread that needs the person, from any bot other than the one they
 * are in. Attention order, not the thread list: a waiting approval stays
 * above a merely recent unread thread. */
export type AttentionThread = { botId: string; botName: string; task: Task & { queued: boolean } };

export function crossBotAttentionThreads(bots: Bot[], queued: Record<string, unknown[]>, exceptBotId?: string): AttentionThread[] {
  // Flatten all conversations before ordering, so waiting decisions and
  // newly completed responses sort across bots. Hidden bots stay out.
  return readyQueue(bots.filter(bot => bot.id !== exceptBotId && !bot.hidden)
    .flatMap(bot => (bot.tasks ?? [{ threadId: bot.threadId, title: bot.name, createdAt: 0, busy: bot.busy, activity: bot.activity }]).map(task => ({ ...task, queued: Boolean(queued[task.threadId]?.length), botId: bot.id, botName: bot.name }))))
    .map(({ botId, botName, ...task }) => ({ botId, botName, task }));
}

/** The one row shape for attention entries: title, bot name, status, jump.
 * Shared by the sidebar bell and the picker's attention section so both say
 * it the same way. */
export function AttentionThreadRows({ entries, onJump }: { entries: AttentionThread[]; onJump: (entry: AttentionThread) => void }) {
  const [error, setError] = useState<string>();
  const [showOlder, setShowOlder] = useState(false);
  // The 30-day rule (shared/ready-queue.ts): a finished result that old is
  // being auto-closed, so it is not offered; old approvals and questions fold
  // into ONE "Older items" row instead of N rows.
  const now = Date.now();
  const older = entries.filter((entry) => olderDisposition(entry.task, now) === "roll-up");
  const shown = entries.filter((entry) => olderDisposition(entry.task, now) === "keep");
  const open = async (entry: AttentionThread) => {
    onJump(entry);
    const result = entry.task.readyResult;
    if (!result) return;
    try {
      await api(`/api/bots/${entry.botId}/tasks/${entry.task.threadId}/review`, { method: "POST", body: JSON.stringify({ resultId: result.id }) });
      setError(undefined);
    } catch { setError("Opened the thread, but could not save its review status. Try again."); }
  };
  return <>
    {error && <p role="alert">{error}</p>}
    {(showOlder ? [...shown, ...older] : shown).map((entry) => {
      const waiting = entry.task.activity === "waiting-on-you";
      const working = !waiting && (entry.task.busy || entry.task.activity === "working");
      const status = readyStatus(entry.task) === "ready" ? "Ready to review" : waiting ? t("task.waiting") : working ? t("chat.activity.working") : entry.task.queued ? t("task.queued") : "Conversation";
      const label = t("attention.item", { title: entry.task.title, name: entry.botName, status });
      const Icon = waiting ? CircleAlert : working ? Loader2 : entry.task.queued ? Clock3 : BellDot;
      return <button key={`${entry.botId}-${entry.task.threadId}`} type="button" aria-label={label} title={label}
        onClick={() => void open(entry)}
        className="flex min-h-11 w-full items-center gap-2.5 px-3.5 py-3 text-left text-base text-ink hover:bg-raised/70">
        <Icon size={15} aria-hidden="true" className={cn("shrink-0", working && "animate-spin text-success", waiting && "text-warning")} />
        <span className="min-w-0 flex-1">
          <span className="block break-words">{entry.task.title}</span>
          <span className="block break-words text-[11px] text-ink-secondary">{entry.botName} · {status}</span>
        </span>
      </button>;
    })}
    {older.length > 0 && (
      <button type="button" aria-expanded={showOlder} onClick={() => setShowOlder((v) => !v)}
        className="flex min-h-11 w-full items-center gap-2.5 px-3.5 py-3 text-left text-base text-ink-secondary hover:bg-raised/70">
        {showOlder ? "Hide older items" : `Older items (${badgeText(older.length)})`}
      </button>
    )}
  </>;
}

/** The escape hatch for other ongoing conversations when their tree is hidden.
 * These are selection-only buttons: no create, rename, move, or delete menu. */
export function SidebarBotActivity({ bot, density }: { bot: Bot; density: SidebarDensity }) {
  const { state, dispatch } = useStore();
  const tasks = threadsWhenTreeHidden(bot, state.pendingQueued).filter((task) => task.threadId !== bot.threadId);
  if (!tasks.length) return null;
  const iconOnly = density === "icons";
  return <div data-sidebar-bot-activity={bot.id} className={cn("mb-1 space-y-0.5", !iconOnly && "ml-6")}>
    {tasks.map((task) => {
      const waiting = task.activity === "waiting-on-you";
      const working = !waiting && (task.busy || task.activity === "working");
      const status = waiting ? t("sidebar.preview.waiting") : working ? t("chat.activity.working") : task.queued ? t("task.queued") : t("task.unread");
      const label = `${bot.name}: ${task.title} · ${status}${task.unread && (waiting || working || task.queued) ? ` · ${t("task.unread")}` : ""}`;
      const Icon = waiting ? CircleAlert : working ? Loader2 : task.queued ? Clock3 : BellDot;
      return <button key={task.threadId} type="button" data-sidebar-activity-row={task.threadId} aria-label={label} title={label}
        onClick={() => dispatch({ type: "switchTask", botId: bot.id, threadId: task.threadId })}
        className={cn("flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] outline-none hover:bg-raised/50 focus-visible:ring-1 focus-visible:ring-accent/60", iconOnly && "justify-center", waiting ? "text-warning" : "text-ink-secondary")}>
        <Icon size={12} aria-hidden="true" className={cn("shrink-0", working && "animate-spin text-success", task.unread && !waiting && !working && "text-accent")} />
        {!iconOnly && <><span className="min-w-0 flex-1 truncate">{task.title}</span><span className="shrink-0 text-[10px]">{waiting ? t("task.waiting") : status}</span>
          {task.unread && (waiting || working || task.queued) && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}</>}
      </button>;
    })}
  </div>;
}
