import { api, useStore } from "@/state/store";
import { useState } from "react";
import { badgeText } from "../../shared/badge-count";
import type { CheckInData } from "../../shared/primary-bot";
import { readDismissedCheckIns, rememberDismissedCheckIn } from "@/lib/checkin-dismissed";

export function CheckInCard({ data, onOpen }: { data: CheckInData; onOpen: (target: NonNullable<CheckInData["items"][number]["target"]>) => void }) {
  const { state } = useStore();
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissedCheckIns());
  const items = data.items.filter(item => {
    if (dismissed.includes(item.id)) return false;
    const task = state.bots.find(bot => bot.id === item.target?.botId)?.tasks?.find(task => task.threadId === item.target?.threadId);
    return !item.resultId || !task?.readyResult || (task.readyResult.id === item.resultId && task.reviewedResultId !== item.resultId);
  });
  const review = async (item: CheckInData["items"][number]) => {
    if (item.target && item.resultId) {
      try { await api(`/api/bots/${item.target.botId}/tasks/${item.target.threadId}/review`, { method: "POST", body: JSON.stringify({ resultId: item.resultId }) }); }
      catch { setError("Could not save review status. Try again."); return; }
    }
    setDismissed(rememberDismissedCheckIn(item.id));
  };
  return <section aria-label="Check-in" className="w-full max-w-xl space-y-3">
    {error && <p role="alert">{error}</p>}
    <h3 className="font-semibold text-ink">{items.length ? `${badgeText(items.length)} ${items.length === 1 ? "thing needs" : "things need"} you` : "All caught up"}</h3>
    {(expanded ? items : items.slice(0, 3)).map((item) => <article key={item.id} className="rounded-xl border border-border p-4">
      <p className="break-words text-base text-ink">{item.sentence}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {item.target && <button type="button" className="min-h-11 min-w-20 rounded-lg bg-accent px-4 text-white" onClick={() => { onOpen(item.target!); if (item.resultId) void review(item); }} aria-label={`Open ${item.target.title}`}>Open</button>}
        <button type="button" className="min-h-11 min-w-20 rounded-lg border border-border px-4" onClick={() => void review(item)} aria-label={`Dismiss ${item.sentence}`}>Dismiss</button>
      </div>
    </article>)}
    {!expanded && items.length > 3 && <button type="button" className="min-h-11 px-4 text-accent" onClick={() => setExpanded(true)}>Show more ({badgeText(items.length - 3)})</button>}
  </section>;
}
