// The included monthly credit on an Ollama account (server/plan-credit.ts):
// what this month's turns have used, and the figure Atomic counts against.
// Ollama Team includes $1,000 a month; unused credit is lost at month end and
// use past it is billed by Ollama, so once it is used up the account walks
// with the pay-per-use keys and the one-time notice opens first.
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { OLLAMA_TEAM_MONTHLY_CREDIT_USD } from "../../shared/provider-accounts";

/** What GET /api/provider-accounts adds for an included-credit plan. */
export interface PlanCreditFields {
  planCreditUsd?: number;
  planCredit?: PlanCreditState;
}

export interface PlanCreditState {
  monthlyCreditUsd: number;
  spentUsd: number;
  leftUsd: number;
  billing: "subscription" | "payPerUse" | "free";
}

const dollars = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(value) ? 0 : 2 })}`;
const quietButton = "rounded-lg border border-hairline/40 px-2.5 py-1 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";

export function planCreditSummary(credit: PlanCreditState | undefined): string {
  if (!credit) return t("planCredit.notTracked");
  if (credit.billing === "payPerUse") return t("planCredit.usedUp", { credit: dollars(credit.monthlyCreditUsd) });
  return t("planCredit.used", { spent: dollars(credit.spentUsd), credit: dollars(credit.monthlyCreditUsd), left: dollars(credit.leftUsd) });
}

export function PlanCreditRow({ instanceId, planCreditUsd, planCredit, onChanged }: {
  instanceId: string;
  planCreditUsd?: number;
  planCredit?: PlanCreditState;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (next: number | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/provider-accounts/${encodeURIComponent(instanceId)}`, { method: "PATCH", body: JSON.stringify({ planCreditUsd: next }) });
      setEditing(false);
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const typed = Number(value.replace(/[$,\s]/g, ""));
  return (
    <div className="mt-1.5" data-plan-credit={instanceId}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-secondary">
        <span className={planCredit?.billing === "payPerUse" ? "text-warning" : undefined}>{planCreditSummary(planCredit)}</span>
        <span className="flex-1" />
        {planCreditUsd !== OLLAMA_TEAM_MONTHLY_CREDIT_USD && (
          <button type="button" disabled={busy} className={quietButton} onClick={() => void save(OLLAMA_TEAM_MONTHLY_CREDIT_USD)}>
            {t("planCredit.team", { credit: dollars(OLLAMA_TEAM_MONTHLY_CREDIT_USD) })}
          </button>
        )}
        <button type="button" disabled={busy} className={quietButton} onClick={() => { setEditing(!editing); setValue(planCreditUsd ? String(planCreditUsd) : ""); }}>
          {t("planCredit.edit")}
        </button>
        {planCreditUsd !== undefined && (
          <button type="button" disabled={busy} className={quietButton} onClick={() => void save(null)}>{t("planCredit.clear")}</button>
        )}
      </div>
      {editing && (
        <form className="mt-1.5 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (typed > 0) void save(typed); }}>
          <input
            inputMode="decimal"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-label={t("planCredit.label")}
            placeholder={String(OLLAMA_TEAM_MONTHLY_CREDIT_USD)}
            disabled={busy}
            className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none"
          />
          <button type="submit" disabled={busy || !(typed > 0)} className="flex w-[72px] shrink-0 items-center justify-center rounded-lg bg-control py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            {busy ? <Loader2 size={13} className="animate-spin" /> : t("common.save")}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
