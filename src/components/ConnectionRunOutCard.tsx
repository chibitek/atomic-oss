// Settings > Engines and tiers: what to do when a connection hits its cap.
import { useState } from "react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { DEFAULT_CONNECTION_RUN_OUT, type ConnectionRunOutPolicy, type EngineTiersView } from "../../shared/engine-tiers";
import { Card } from "./SettingsPrimitives";

const OPTIONS = [
  { value: "ask" as const, label: "engineTiers.runOut.ask" as const, detail: "engineTiers.runOut.askDetail" as const },
  { value: "ask-before-paid" as const, label: "engineTiers.runOut.askBeforePaid" as const, detail: "engineTiers.runOut.askBeforePaidDetail" as const },
  { value: "keep-going" as const, label: "engineTiers.runOut.keepGoing" as const, detail: "engineTiers.runOut.keepGoingDetail" as const },
];

export function ConnectionRunOutCard({ policy = DEFAULT_CONNECTION_RUN_OUT, onView }: { policy?: ConnectionRunOutPolicy; onView: (view: EngineTiersView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (connectionRunOut: ConnectionRunOutPolicy) => {
    if (connectionRunOut === policy || busy) return;
    setBusy(true);
    setError(null);
    try {
      onView(await api<EngineTiersView>("/api/engine-tiers/connection-run-out", { method: "PUT", body: JSON.stringify({ connectionRunOut }) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className="text-[14px] font-medium text-ink">{t("engineTiers.runOut.setting")}</div>
      <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("engineTiers.runOut.settingDetail")}</div>
      <fieldset className="mt-3 space-y-2" disabled={busy}>
        <legend className="sr-only">{t("engineTiers.runOut.setting")}</legend>
        {OPTIONS.map((option) => (
          <label key={option.value} className="flex cursor-pointer items-start gap-2 text-[13px] text-ink">
            <input
              type="radio"
              className="mt-1"
              name="connection-run-out"
              value={option.value}
              checked={policy === option.value}
              onChange={() => void save(option.value)}
            />
            <span>
              <span className="font-medium">{t(option.label)}</span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-secondary">{t(option.detail)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {error ? <div className="mt-2 text-[12px] text-danger">{error}</div> : null}
    </Card>
  );
}
