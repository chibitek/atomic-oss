import { Check, Target, Zap } from "lucide-react";

import type { ApprovalMode } from "../../shared/approval-mode";
import { cn } from "@/lib/cn";
import { APPROVAL_LEVELS_URL, openExternalLink } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import type { ApprovalMenuModel, ApprovalMenuRow } from "./approval-mode-menu";

/** The open level picker: the question, why GOD MODE is on when it is, and
 * one row per level with GOD MODE first. No state of its own, so every row's
 * behaviour is readable from the model it was given. */
export function ApprovalModeMenu({ model, providerName, planUnavailable, className, onSelect, onClose, onOpenGoal }: {
  model: ApprovalMenuModel;
  providerName: string;
  /** This engine cannot enforce Plan, so the list has no Plan row. */
  planUnavailable: boolean;
  className?: string;
  onSelect: (mode: ApprovalMode) => void;
  onClose: () => void;
  /** Opens the composer's Goal control. Only the composer has one. */
  onOpenGoal?: () => void;
}) {
  return (
    <div role="menu" aria-label={t("approvalMode.menuAria", { provider: providerName })} data-god-mode={model.godMode ?? "off"} className={className}>
      <div className="border-b border-hairline/20 px-4 py-3">
        <div className="text-[14px] font-medium text-ink">
          {t("approvalMode.question", { provider: providerName })}
        </div>
        <button
          type="button"
          onClick={() => void openExternalLink(APPROVAL_LEVELS_URL)}
          className="mt-1 text-[12px] text-ink-secondary underline underline-offset-2 hover:text-ink"
        >
          {t("approvalMode.learnMore")}
        </button>
        {model.note && (
          // The amber of the composer's full access badge: a state the person
          // chose, not a fault. The text stays in the ink colour so it reads
          // on every skin; only the bolt and the tint carry the amber.
          <div data-testid="approval-god-mode-note" className="mt-2.5 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2">
            <Zap size={14} fill="currentColor" className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 text-[12px] leading-snug text-ink">
              <p>{model.note}</p>
              {onOpenGoal && (
                <button
                  type="button"
                  data-testid="approval-goal-hint"
                  onClick={() => { onClose(); onOpenGoal(); }}
                  className="mt-1.5 inline-flex items-start gap-1 text-left underline underline-offset-2 hover:opacity-80"
                >
                  <Target size={13} className="mt-px shrink-0" aria-hidden="true" />
                  <span>{t("approvalMode.godMode.goalHint")}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-col py-1.5">
        {planUnavailable && <p className="px-4 py-2 text-xs text-ink-secondary">{t("approvalMode.plan.unavailable")}</p>}
        {model.rows.map((row) => (
          <ApprovalModeMenuRow key={row.mode} row={row} onChoose={() => { if (row.selectable) onSelect(row.mode); onClose(); }} />
        ))}
        {model.footer && (
          <div className="border-t border-hairline/20 px-4 py-2.5 text-[11.5px] leading-snug text-ink-secondary">{model.footer}</div>
        )}
      </div>
    </div>
  );
}

function ApprovalModeMenuRow({ row, onChoose }: { row: ApprovalMenuRow; onChoose: () => void }) {
  const Icon = row.Icon;
  // A row that is in force has nothing to choose; a row that cannot be chosen
  // here stays readable, and focusable, so its reason is not lost.
  const blocked = !row.selectable && !row.checked;
  const reasonId = row.reason ? `approval-level-${row.mode}-reason` : undefined;
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={row.checked}
      aria-disabled={blocked || undefined}
      aria-describedby={reasonId}
      data-mode={row.mode}
      title={row.hint}
      onClick={onChoose}
      className={cn("flex items-start gap-3 px-4 py-3 text-left", blocked ? "cursor-not-allowed" : "hover:bg-raised-hover")}
    >
      <Icon size={18} className={cn("mt-0.5 shrink-0", row.checked && row.mode === "full" ? "text-warning" : blocked ? "opacity-40" : "opacity-80")} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[14px] text-ink">
          <span className={cn(blocked && "text-ink-secondary")}>{row.label}</span>
          {row.checked && <Check size={15} className="shrink-0" aria-hidden="true" />}
          {row.fallback && (
            <span data-testid="approval-fallback-level" className="rounded-full border border-hairline/40 px-2 py-px text-[11px] leading-snug text-ink-secondary">
              {t("approvalMode.godMode.fallback")}
            </span>
          )}
        </span>
        <span className="text-[12.5px] leading-snug text-ink-secondary">{row.description}</span>
        {row.reason && <span id={reasonId} className="mt-1 text-[12.5px] leading-snug text-ink">{row.reason}</span>}
      </span>
    </button>
  );
}
