// Settings > AI & accounts > Classes & failover > "Allow free models"
// (docs/specs/free-models-in-auto). Off by default, one tap either way. When
// on, Atomic Engine (Auto) uses the person's free accounts after every
// subscription and local model and before any pay-per-use key. The one
// warning is the sentence under the switch (Erick, 2026-12-29).
import { useState } from "react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { FREE_SESSION_WARNING, type EngineTiersView } from "../../shared/engine-tiers";
import { Card, Switch } from "./SettingsPrimitives";

export function FreeModelsCard({ on, onView }: { on: boolean; onView: (view: EngineTiersView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (includeFree: boolean) => {
    setBusy(true);
    setError(null);
    try {
      onView(await api<EngineTiersView>("/api/engine-tiers/include-free", { method: "PUT", body: JSON.stringify({ includeFree }) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className="flex items-center justify-between gap-3" data-free-models={on ? "on" : "off"}>
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("engineTiers.free.setting")}</div>
          <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("engineTiers.free.settingDetail")} {FREE_SESSION_WARNING}</div>
        </div>
        <Switch aria-label={t("engineTiers.free.setting")} checked={on} disabled={busy} onClick={() => void save(!on)} />
      </div>
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
    </Card>
  );
}
