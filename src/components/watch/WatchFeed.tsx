import { formatVideoTime, type WatchClaim, type WatchDetection, type WatchLiveState, type WatchSummaryState } from "../../../shared/watch-along";
import type { Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { budgetNumbers } from "./watch-feed";

const VERDICT_TONE: Readonly<Record<WatchClaim["verdict"], string>> = {
  solid: "border-success/40 text-success",
  plausible: "border-warning/40 text-warning",
  nonsense: "border-danger/40 text-danger",
};

/** The claim card: the quote, the verdict as a word, and the reason. */
export function ClaimCard({ claim }: { claim: WatchClaim }) {
  return (
    <div className="mx-5 mb-1 rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[12.5px]">
      <div className="flex items-baseline gap-2">
        <span className="shrink-0 font-medium uppercase tracking-wide text-ink-secondary">{t("watch.claim.label")}</span>
        <span className="min-w-0 flex-1 text-ink">&ldquo;{claim.quote}&rdquo;</span>
        <span className={`shrink-0 rounded border px-1.5 font-semibold uppercase ${VERDICT_TONE[claim.verdict]}`}>{t(`watch.claim.${claim.verdict}`)}</span>
      </div>
      <p className="mt-1 text-ink-secondary">{claim.reason}</p>
    </div>
  );
}

/** Above a Watch-Along message: the second it is about (click to seek) and
 * its claim card. Nothing for an ordinary message. */
export function WatchLead({ message, onSeek }: { message: Message; onSeek(atMs: number): void }) {
  const watch = message.watch;
  if (!watch || (watch.kind !== "answer" && !watch.shown)) return null;
  const time = formatVideoTime(watch.atMs);
  const note = message.role === "user" && watch.frame && watch.frame !== "sent" ? t(`watch.frame.${watch.frame}`) : null;
  return (
    <>
      <div className="mx-5 -mb-1 mt-2">
        <button
          type="button"
          onClick={() => onSeek(watch.atMs)}
          aria-label={t("watch.feed.seek", { time })}
          title={t("watch.feed.seek", { time })}
          className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11.5px] text-accent hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {time}
        </button>
      </div>
      {watch.claim && <ClaimCard claim={watch.claim} />}
      {note && <p className="mx-5 mt-1 text-right text-[11.5px] text-ink-secondary">{note}</p>}
    </>
  );
}

function DetectionChip({ detection, onSeek }: { detection: WatchDetection; onSeek(atMs: number): void }) {
  const kind = t(`watch.detection.${detection.kind}`);
  return (
    <button
      type="button"
      onClick={() => onSeek(detection.atMs)}
      title={t("watch.feed.seek", { time: formatVideoTime(detection.atMs) })}
      className="inline-flex max-w-[28ch] shrink-0 items-center gap-1 rounded-full border border-hairline/40 bg-panel px-2 py-0.5 text-[11.5px] hover:bg-raised"
    >
      <span className="text-ink-secondary">{kind}</span>
      <span className="truncate text-ink">{detection.value}</span>
    </button>
  );
}

/** One sentence on the end-of-video summary and where it was saved. */
export function summaryLine(summary: WatchSummaryState | undefined): string | null {
  if (!summary) return null;
  if (summary.status === "writing") return t("watch.summary.writing");
  if (summary.status === "off") return t("watch.summary.off");
  if (summary.status === "failed") return t("watch.summary.failed");
  if (summary.nexus === "saved") return t("watch.summary.saved");
  if (summary.nexus === "off") return t("watch.summary.nexusOff");
  if (summary.nexus === "not-connected") return t("watch.summary.nexusNotConnected");
  return t("watch.summary.nexusNotSaved");
}

/** Under the player and the transcript line (WatchTranscriptLine): the
 * budget chip, the HIPAA line, why commentary stopped, and one chip per
 * detected item. */
export function WatchStatus({ state, onSeek, onWrapUp }: { state: WatchLiveState; onSeek(atMs: number): void; onWrapUp?(): void }) {
  const budget = budgetNumbers(state);
  const summary = summaryLine(state.summary);
  return (
    <div role="region" aria-label={t("watch.status.label")} className="mt-2 space-y-1.5 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-secondary">
        {state.hipaa && <span className="font-medium text-ink">{t("watch.status.hipaa")}</span>}
        {state.commenting && <span>{t("watch.status.commenting")}</span>}
        {!state.summary && onWrapUp && (
          <button type="button" onClick={onWrapUp} className="rounded px-1.5 py-0.5 text-accent hover:bg-raised">{t("watch.summary.wrapUp")}</button>
        )}
        <span
          title={t("watch.status.budgetTitle", { used: budget.used, limit: budget.limit })}
          className={`ml-auto rounded px-1.5 py-0.5 font-mono ${budget.warn ? "bg-warning/15 text-warning" : "bg-inset"}`}
        >
          {t("watch.status.budget", { used: budget.used, limit: budget.limit })}
        </span>
      </div>
      {state.stopped === "budget" && <p role="status" className="text-ink">{t("watch.status.budgetStopped", { limit: budget.limit })}</p>}
      {summary && <p role="status" className="text-ink">{summary}</p>}
      {state.detections.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-ink-secondary">{t("watch.detections.label")}</span>
          {state.detections.map((detection) => (
            <DetectionChip key={`${detection.kind}:${detection.value}`} detection={detection} onSeek={onSeek} />
          ))}
        </div>
      )}
    </div>
  );
}
