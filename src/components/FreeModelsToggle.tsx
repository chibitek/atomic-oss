// "Allow free models" in the model picker: the same setting as Settings > AI &
// accounts > Classes & failover (engineTiers.includeFree,
// docs/specs/free-models-in-auto), next to Atomic Engine (Auto). One tap
// either way; the hint carries the one warning (Erick, 2026-12-29).
import { useEffect, useState } from "react";
import { Check } from "lucide-react";

import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { EngineTiersView } from "../../shared/engine-tiers";

export function FreeModelsToggle({ on, disabled }: { on: boolean | undefined; disabled?: boolean }) {
  const [value, setValue] = useState(Boolean(on));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(Boolean(on)), [on]);
  const save = async (includeFree: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const view = await api<EngineTiersView>("/api/engine-tiers/include-free", { method: "PUT", body: JSON.stringify({ includeFree }) });
      setValue(Boolean(view.includeFree));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={value} data-class-item="free" data-free-toggle={value ? "on" : "off"}
      disabled={disabled || busy || on === undefined} onClick={() => void save(!value)}
      className={cn("flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-control/60",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-not-allowed disabled:hover:bg-transparent")}>
      <span className="min-w-0">
        <span className="block text-[13px] text-ink">{t("modelClasses.freeToggle")}</span>
        <span className="block text-[11.5px] text-ink-secondary">{error ?? t("modelClasses.freeToggleHint")}</span>
      </span>
      {value && <Check size={14} className="shrink-0 text-accent" />}
    </button>
  );
}
