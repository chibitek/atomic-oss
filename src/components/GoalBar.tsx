import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Pause, Play, Target, Trash2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { useStore, type Message } from "@/state/store";
import type { GroupGoalRunCardData } from "../../shared/group-goal-run";
import { GodModeRunBar, GodModeRunStarter } from "./GodModeRunBar";

/** Statuses a goal can still come back from: the bar stays pinned for these. */
const OPEN = new Set<GroupGoalRunCardData["status"]>(["working", "paused", "needs-input", "blocked", "limit-reached"]);

const LABEL: Record<GroupGoalRunCardData["status"], string> = {
  working: "Working goal",
  paused: "Paused goal",
  "needs-input": "Goal needs your input",
  blocked: "Blocked goal",
  "limit-reached": "Goal hit its turn limit",
  completed: "Completed goal",
  stopped: "Stopped goal",
  failed: "Failed goal",
};

/** The thread's newest goal receipt, when that goal is still open. */
export function openGoalRun(messages: readonly Message[]): GroupGoalRunCardData | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const run = messages[i]!.kind === "goal.run" ? messages[i]!.goalRun : undefined;
    if (run) return OPEN.has(run.status) ? run : undefined;
  }
  return undefined;
}

/** "2d 21h 1m 27s", dropping leading zero units. */
export function goalElapsed(ms: number): string {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (d || h) parts.push(`${h}h`);
  if (d || h || m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

/** Pinned above the composer while the thread has an open goal. Controls
 * send the same /goal commands a person could type. */
export function GoalBar({ messages, bot }: { messages: readonly Message[]; bot: { id: string; threadId?: string } }) {
  const { dispatch } = useStore();
  const onCommand = (text: string) =>
    dispatch({ type: "send", botId: bot.id, text, sendId: crypto.randomUUID(), threadId: bot.threadId });
  const run = openGoalRun(messages);
  const [now, setNow] = useState(() => Date.now());
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!run) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run]);
  if (!run) return <GodModeRunStarter bot={bot} />;
  if (run.godMode) return <GodModeRunBar run={{ ...run, godMode: run.godMode }} bot={bot} />;

  const working = run.status === "working";
  const stop = () => {
    if (window.confirm("Stop this goal? You can start a new one with /goal.")) onCommand("/goal stop");
  };

  return (
    <div className="px-5 pb-2">
      <section
        aria-label={LABEL[run.status]}
        className={cn("mx-auto w-full max-w-[760px] rounded-2xl border bg-card px-3 py-2 shadow-sm",
          working ? "border-accent/30" : "border-warning/35")}
      >
        <div className="flex items-center gap-2 text-[12.5px]">
          <Target aria-hidden="true" className={cn("size-4 shrink-0", working ? "text-accent" : "text-warning")} />
          <span className="shrink-0 font-medium text-ink">{LABEL[run.status]}</span>
          <span className="min-w-0 flex-1 truncate text-ink-secondary">{run.goal}</span>
          <span className="shrink-0 tabular-nums text-ink-secondary/80">{goalElapsed(now - run.startedAt)}</span>
          <button type="button" className="rounded-md p-1 text-ink-secondary hover:bg-inset hover:text-ink" title="Stop goal" onClick={stop}>
            <Trash2 aria-hidden="true" className="size-3.5" />
          </button>
          <button
            type="button"
            className="rounded-md p-1 text-ink-secondary hover:bg-inset hover:text-ink"
            title={working ? "Pause goal" : "Resume goal"}
            onClick={() => onCommand(working ? "/goal pause" : "/goal resume")}
          >
            {working ? <Pause aria-hidden="true" className="size-3.5" /> : <Play aria-hidden="true" className="size-3.5" />}
          </button>
          <button
            type="button"
            className="rounded-md p-1 text-ink-secondary hover:bg-inset hover:text-ink"
            title={expanded ? "Hide details" : "Show details"}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronUp aria-hidden="true" className="size-3.5" />}
          </button>
        </div>
        {expanded && (
          <div className="mt-2 space-y-1 border-t border-hairline/45 pt-2 text-[12.5px] leading-relaxed">
            <p className="whitespace-pre-wrap text-ink">{run.goal}</p>
            {run.detail && <p className="text-ink-secondary">{run.detail}</p>}
            <p className="text-ink-secondary/80">Turn {Math.min(run.turnCount + (working ? 1 : 0), run.maxTurns)} of {run.maxTurns}</p>
          </div>
        )}
      </section>
    </div>
  );
}
