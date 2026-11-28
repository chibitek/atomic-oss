// "Allow free models" in the model picker (Erick, 2026-11-15): the same
// setting as Settings > Classes & failover (engineTiers.includeFree,
// docs/specs/free-models-in-auto), next to Atomic Engine (Auto). Free models
// come after every subscription and before pay-per-use. Off is one tap; on
// asks first with the same risks as the Settings card.
import { useEffect, useState } from "react";
import { Check, ShieldAlert } from "lucide-react";

import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { EngineTiersView } from "../../shared/engine-tiers";
import { ConfirmDialog } from "./ConfirmDialog";
import { FreeRiskList } from "./FreeModelsCard";

export function FreeModelsToggle({ on, disabled }: { on: boolean | undefined; disabled?: boolean }) {
  const [value, setValue] = useState(Boolean(on));
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(Boolean(on)), [on]);
  const save = async (includeFree: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const view = await api<EngineTiersView>("/api/engine-tiers/include-free", { method: "PUT", body: JSON.stringify({ includeFree }) });
      setValue(Boolean(view.includeFree));
      setAsking(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" role="menuitemcheckbox" aria-checked={value} data-class-item="free" data-free-toggle={value ? "on" : "off"}
        disabled={disabled || busy || on === undefined} onClick={() => (value ? void save(false) : setAsking(true))}
        className={cn("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-control/60",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-not-allowed disabled:hover:bg-transparent")}>
        <span className="min-w-0">
          <span className="block text-[13px] text-ink">{t("modelClasses.freeToggle")}</span>
          <span className="block text-[11.5px] text-ink-secondary">{error ?? t("modelClasses.freeToggleHint")}</span>
        </span>
        {value ? <Check size={14} className="shrink-0 text-accent" /> : <ShieldAlert size={14} className="shrink-0 text-warning" aria-hidden />}
      </button>
      <ConfirmDialog open={asking} tone="danger" icon={<ShieldAlert size={20} />} title={t("engineTiers.free.confirm.title")}
        body={<><p className="mb-3">{t("engineTiers.free.confirm.lead")}</p><FreeRiskList /></>}
        confirmLabel={t("engineTiers.free.confirm.action")} pending={busy} onCancel={() => setAsking(false)} onConfirm={() => void save(true)} />
    </>
  );
}
