// Every conversation a bot has had, one click from its chat. Opening a bot
// lands on the one used most recently; this is where the others live,
// including work other bots handed it.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { History, Search } from "lucide-react";
import { useStore, type Bot, type Task } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { formatConversationTime } from "@/lib/relative-time";
import { filterTasks, threadPreviewLine } from "./TaskPicker";
import { Tooltip } from "./Tooltip";
import { formatUpdatedAt, isArchived, threadRecency } from "./SidebarThreadRow";

type HistoryTask = Pick<Task, "threadId" | "title" | "createdAt" | "updatedAt" | "busy" | "activity" | "unread" | "openedBy" | "archivedAt" | "routineRunId" | "lastPreview" | "lastRole">;

export type HistoryEntry = {
  threadId: string;
  title: string;
  preview: string;
  at: number;
  unread: boolean;
  status: "waiting" | "working" | null;
  from: string | null;
  routine: boolean;
  archived: boolean;
};

/** Bot-opened threads are born "@Chibi" or "@Chibi · parallel work". The
 * opener already shows as a "From Chibi" tag, so the title keeps only what
 * the work was, or says whose conversation it is when nothing else is left. */
export function historyTitle(task: Pick<HistoryTask, "title" | "openedBy">): string {
  const title = task.title.trim();
  const name = task.openedBy?.name.trim();
  if (!name) return title;
  const handle = `@${name}`;
  if (title === handle) return t("history.conversationWith", { name });
  const prefix = title.match(/^@[^·]+?\s*·\s*/);
  if (!prefix || prefix[0].replace(/\s*·\s*$/, "") !== handle) return title;
  const rest = title.slice(prefix[0].length).trim();
  if (!rest) return t("history.conversationWith", { name });
  return rest.charAt(0).toLocaleUpperCase() + rest.slice(1);
}

/** All of a bot's conversations, newest first, including routine runs,
 * archived threads and work another bot opened. */
export function historyEntries(bot: { tasks?: HistoryTask[] }): HistoryEntry[] {
  return (bot.tasks ?? [])
    .map((task, index) => ({ task, index }))
    .sort((a, b) => threadRecency(b.task) - threadRecency(a.task) || a.index - b.index)
    .map(({ task }) => ({
      threadId: task.threadId,
      title: historyTitle(task),
      preview: threadPreviewLine(task),
      at: threadRecency(task),
      unread: Boolean(task.unread),
      status: task.activity === "waiting-on-you" ? "waiting" : task.activity === "working" || task.busy ? "working" : null,
      from: task.openedBy?.name.trim() || null,
      routine: Boolean(task.routineRunId),
      archived: isArchived(task),
    }));
}

/** The recent section under an empty chat: the newest other threads. */
export function recentHistory(bot: Pick<Bot, "threadId"> & { tasks?: HistoryTask[] }, limit = 5): HistoryEntry[] {
  return historyEntries(bot).filter((entry) => entry.threadId !== bot.threadId).slice(0, limit);
}

function Badge({ children }: { children: string }) {
  return <span className="rounded-full bg-inset px-1.5 py-px text-[10.5px] font-medium text-ink-secondary">{children}</span>;
}

export function HistoryRow({ entry, active, onOpen }: { entry: HistoryEntry; active: boolean; onOpen: (threadId: string) => void }) {
  const statusLabel = entry.status === "waiting" ? t("sidebar.chats.waiting") : entry.status === "working" ? t("chat.activity.working") : null;
  return (
    <button
      type="button"
      data-history-row={entry.threadId}
      aria-current={active ? "true" : undefined}
      onClick={() => onOpen(entry.threadId)}
      className={cn(
        "flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
        active ? "bg-raised/70" : "hover:bg-raised/50 focus-visible:bg-raised/50",
      )}
    >
      <span className="mt-[5px] flex size-2 shrink-0 items-center justify-center">
        {statusLabel
          ? <span role="img" aria-label={statusLabel} title={statusLabel} className={cn("size-2 rounded-full", entry.status === "waiting" ? "bg-warning" : "animate-pulse bg-accent")} />
          : entry.unread ? <span role="img" aria-label={t("task.unread")} className="size-1.5 rounded-full bg-accent" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-[13px] text-ink", entry.unread && "font-semibold")}>{entry.title}</span>
          <time
            dateTime={entry.at > 0 ? new Date(entry.at).toISOString() : undefined}
            title={formatUpdatedAt(entry.at)}
            className="shrink-0 text-[10.5px] text-ink-secondary"
          >
            {formatConversationTime(entry.at)}
          </time>
        </span>
        {entry.preview && <span className="block truncate text-[11.5px] text-ink-secondary">{entry.preview}</span>}
        {(entry.from || entry.routine || entry.archived) && <span className="mt-1 flex flex-wrap gap-1">
          {entry.from && <Badge>{t("history.from", { name: entry.from })}</Badge>}
          {entry.routine && <Badge>{t("history.routine")}</Badge>}
          {entry.archived && <Badge>{t("task.archived")}</Badge>}
        </span>}
      </span>
    </button>
  );
}

/** Up and Down walk the rows; Up from the first row goes back to search. */
function moveFocus(event: ReactKeyboardEvent<HTMLElement>, list: HTMLElement | null, search: HTMLInputElement | null) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...(list?.querySelectorAll<HTMLButtonElement>("[data-history-row]") ?? [])];
  if (!rows.length) return;
  event.preventDefault();
  const at = rows.findIndex((row) => row === document.activeElement);
  if (event.key === "ArrowDown") rows[Math.min(at + 1, rows.length - 1)]?.focus();
  else if (at <= 0) search?.focus();
  else rows[at - 1]?.focus();
}

export function HistoryList({ entries, query, activeThreadId, onOpen }: {
  entries: HistoryEntry[];
  query: string;
  activeThreadId: string;
  onOpen: (threadId: string) => void;
}) {
  const shown = filterTasks(entries, query);
  if (!shown.length) {
    return (
      <p className="px-3 py-6 text-center text-[13px] text-ink-secondary">
        {query.trim() ? t("history.noMatch", { query: query.trim() }) : t("history.empty")}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-0.5" aria-label={t("history.list")}>
      {shown.map((entry) => (
        <li key={entry.threadId}>
          <HistoryRow entry={entry} active={entry.threadId === activeThreadId} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** The clock in the chat header and the panel it opens. The parent owns the
 * open state so an empty chat's "See all history" can open the same panel. */
export function ThreadHistoryButton({ bot, open, onOpenChange, showLabel = false }: { showLabel?: boolean; bot: Bot; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { dispatch } = useStore();
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const entries = historyEntries(bot);

  const close = (refocus: boolean) => {
    onOpenChange(false);
    setQuery("");
    if (refocus) trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const onDown = (event: MouseEvent) => {
      // SAFETY: a mousedown target inside a document is always a DOM Node
      if (!root.current?.contains(event.target as Node)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const openThread = (threadId: string) => {
    if (threadId !== bot.threadId) dispatch({ type: "switchTask", botId: bot.id, threadId });
    close(false);
  };

  return (
    <div className="relative" ref={root}>
      <Tooltip label={t("history.title")}>
        <button
          ref={trigger}
          type="button"
          onClick={() => (open ? close(false) : onOpenChange(true))}
          aria-label={t("history.title")}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn("flex items-center gap-2 rounded-md p-1.5 hover:bg-raised", open ? "text-accent" : "text-ink-secondary hover:text-ink")}
        >
          <History size={18} aria-hidden="true" />{showLabel && <span>{t("history.title")}</span>}
        </button>
      </Tooltip>
      {open && (
        <div
          role="dialog"
          aria-label={t("history.title")}
          data-thread-history
          className="absolute right-0 top-full z-40 mt-1.5 flex max-h-[min(520px,70vh)] w-[340px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-2xl border border-hairline/40 bg-raised/95 shadow-2xl shadow-black/40 backdrop-blur-md"
        >
          <div className="px-3 pb-1.5 pt-3">
            <div className="pb-2 text-[13px] font-semibold text-ink">{t("history.title")}</div>
            <div className="flex items-center gap-2 rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 focus-within:border-accent/60">
              <Search size={13} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              <input
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.nativeEvent.stopImmediatePropagation();
                    setQuery("");
                    return;
                  }
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    const first = filterTasks(entries, query)[0];
                    if (first) openThread(first.threadId);
                    return;
                  }
                  moveFocus(event, list.current, search.current);
                }}
                placeholder={t("history.search")}
                aria-label={t("history.search")}
                className="w-full bg-transparent text-[12.5px] text-ink placeholder:text-ink-secondary focus:outline-none"
              />
            </div>
          </div>
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5" onKeyDown={(event) => moveFocus(event, list.current, search.current)}>
            <HistoryList entries={entries} query={query} activeThreadId={bot.threadId} onOpen={openThread} />
          </div>
        </div>
      )}
    </div>
  );
}

/** Under an empty chat: the newest other conversations, so work other bots
 * handed over is visible without hunting for it. */
export function RecentConversations({ bot, onSeeAll }: { bot: Bot; onSeeAll: () => void }) {
  const { dispatch } = useStore();
  const recent = recentHistory(bot);
  if (!recent.length) return null;
  return (
    <section
      aria-label={t("history.recent")}
      data-recent-conversations
      className="mt-4 w-full max-w-[440px] rounded-2xl border border-hairline/40 bg-raised/60 p-1.5 text-left shadow-sm backdrop-blur-sm"
    >
      <h2 className="px-2.5 pb-1 pt-1.5 text-[11.5px] font-medium text-ink-secondary">{t("history.recent")}</h2>
      <ul className="flex flex-col gap-0.5">
        {recent.map((entry) => (
          <li key={entry.threadId}>
            <HistoryRow entry={entry} active={false} onOpen={(threadId) => dispatch({ type: "switchTask", botId: bot.id, threadId })} />
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onSeeAll}
        className="mt-0.5 w-full rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-accent hover:bg-raised/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {t("history.seeAll")}
      </button>
    </section>
  );
}
