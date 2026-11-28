import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Square, Zap } from "lucide-react";

import { cn } from "@/lib/cn";
import { godModeEnabled } from "@/lib/feature-flags";
import { useStore } from "@/state/store";
import type { GroupGoalRunCardData } from "../../shared/group-goal-run";
import { formatGodModeCountdown, GOD_MODE_RUN_DEFAULT_MS } from "../../shared/god-mode-run";

const HOURS = [1, 2, 4, 8] as const;

function useSend(bot: { id: string; threadId?: string }) {
  const { dispatch } = useStore();
  return (text: string) => dispatch({ type: "send", botId: bot.id, text, sendId: crypto.randomUUID(), threadId: bot.threadId });
}

/** The /godmode command a start sends: the server's goal runner owns the run. */
export function godModeRunCommand(goal: string, hours: number): string {
  return `/godmode --hours ${hours} ${goal.trim()}`;
}

/** Pinned above the composer while GOD MODE is on and the conversation has
 * no open goal: start a timed run that works until the goal is done. */
export function GodModeRunStarter({ bot }: { bot: { id: string; threadId?: string } }) {
  const { state } = useStore();
  const send = useSend(bot);
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState("");
  const [hours, setHours] = useState(GOD_MODE_RUN_DEFAULT_MS / 3_600_000);
  if (!godModeEnabled(state.config)) return null;
  const start = () => {
    if (!goal.trim()) return;
    send(godModeRunCommand(goal, hours));
    setGoal("");
    setOpen(false);
  };
  return (
    <div className="px-5 pb-2">
      <section aria-label="GOD MODE run" className="mx-auto w-full max-w-[760px] rounded-2xl border border-accent/30 bg-card px-3 py-2 shadow-sm">
        {!open ? (
          <button type="button" className="flex items-center gap-2 text-[12.5px] font-medium text-accent hover:underline" onClick={() => setOpen(true)}>
            <Zap aria-hidden="true" className="size-4" />
            Start a GOD MODE run: non stop until the goal is done
          </button>
        ) : (
          <form className="flex items-center gap-2 text-[12.5px]" onSubmit={(event) => { event.preventDefault(); start(); }}>
            <Zap aria-hidden="true" className="size-4 shrink-0 text-accent" />
            <input
              autoFocus
              aria-label="Goal for the GOD MODE run"
              className="min-w-0 flex-1 rounded-md bg-inset px-2 py-1 text-ink outline-none"
              placeholder="What should be finished?"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
            />
            <select aria-label="Run length" className="rounded-md bg-inset px-1.5 py-1 text-ink" value={hours} onChange={(event) => setHours(Number(event.target.value))}>
              {HOURS.map((value) => <option key={value} value={value}>{value} h</option>)}
            </select>
            <button type="submit" disabled={!goal.trim()} className="rounded-md bg-accent px-2.5 py-1 font-medium text-white disabled:opacity-50">Start</button>
            <button type="button" className="rounded-md px-1.5 py-1 text-ink-secondary hover:bg-inset" onClick={() => setOpen(false)}>Cancel</button>
          </form>
        )}
      </section>
    </div>
  );
}

const ACTION: Record<string, string> = { approved: "Approved", continued: "Kept going", switched: "Switched", answered: "Answered", blocked: "Refused" };

/** A running GOD MODE run: countdown, Stop, and everything it approved. */
export function GodModeRunBar({ run, bot }: { run: GroupGoalRunCardData & { godMode: NonNullable<GroupGoalRunCardData["godMode"]> }; bot: { id: string; threadId?: string } }) {
  const send = useSend(bot);
  const [now, setNow] = useState(() => Date.now());
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const working = run.status === "working";
  const left = run.godMode.endsAt - now;
  return (
    <div className="px-5 pb-2">
      <section aria-label="GOD MODE run" className={cn("mx-auto w-full max-w-[760px] rounded-2xl border bg-card px-3 py-2 shadow-sm", working ? "border-accent/40" : "border-warning/35")}>
        <div className="flex items-center gap-2 text-[12.5px]">
          <Zap aria-hidden="true" className={cn("size-4 shrink-0", working ? "text-accent" : "text-warning")} />
          <span className="shrink-0 font-semibold text-ink">GOD MODE run</span>
          <span className="min-w-0 flex-1 truncate text-ink-secondary">{run.goal}</span>
          <span aria-label="Time left" className="shrink-0 tabular-nums font-medium text-ink">{working ? formatGodModeCountdown(left) : run.status === "limit-reached" ? "time is up" : run.status}</span>
          <span className="shrink-0 text-ink-secondary/80">attempt {run.godMode.attempts + 1}</span>
          {working && (
            <button type="button" className="flex items-center gap-1 rounded-md bg-danger/10 px-2 py-0.5 font-medium text-danger hover:bg-danger/20" onClick={() => send("/godmode stop")}>
              <Square aria-hidden="true" className="size-3" /> Stop
            </button>
          )}
          <button type="button" className="rounded-md p-1 text-ink-secondary hover:bg-inset hover:text-ink" title={expanded ? "Hide what it approved" : "Show what it approved"} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {expanded ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronUp aria-hidden="true" className="size-3.5" />}
          </button>
        </div>
        {expanded && (
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto border-t border-hairline/45 pt-2 text-[12px] leading-relaxed">
            {run.detail && <p className="text-ink-secondary">{run.detail}</p>}
            {run.godMode.log.length === 0 ? <p className="text-ink-secondary/80">Nothing approved yet.</p> : [...run.godMode.log].reverse().map((entry, index) => (
              <p key={`${entry.at}-${index}`} className={cn(entry.action === "blocked" ? "text-danger" : "text-ink-secondary")}>
                <span className="tabular-nums text-ink-secondary/70">{new Date(entry.at).toLocaleTimeString()}</span>{" "}
                <span className="font-medium">{ACTION[entry.action] ?? entry.action}</span> {entry.detail}
              </p>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
