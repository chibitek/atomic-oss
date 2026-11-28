// Settings > Engines and tiers > "Include free models in Auto"
// (docs/specs/free-models-in-auto). Off by default. When on, free-tier
// provider accounts become a last-resort band after subscriptions and
// pay-per-use keys. A free turn has the same memory and context as every other turn,
// so the risks (what it may keep, Nexus and PAW going with it, client-data
// bots falling back) stay on the card. Turning it on asks first; the risks
// stay on the card either way, in red while it is on.
import { useState } from "react";
import { AlertTriangle, ShieldAlert } from "lucide-react";

import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { EngineTiersView } from "../../shared/engine-tiers";
import { ConfirmDialog } from "./ConfirmDialog";
import { Card, Switch } from "./SettingsPrimitives";

const RISKS = [
  ["engineTiers.free.risk.keep.title", "engineTiers.free.risk.keep.body"],
  ["engineTiers.free.risk.weaker.title", "engineTiers.free.risk.weaker.body"],
  ["engineTiers.free.risk.limits.title", "engineTiers.free.risk.limits.body"],
  ["engineTiers.free.risk.locked.title", "engineTiers.free.risk.locked.body"],
  ["engineTiers.free.risk.client.title", "engineTiers.free.risk.client.body"],
] as const;

export function FreeRiskList() {
  return (
    <ul className="space-y-2" data-free-risks>
      {RISKS.map(([title, body]) => (
        <li key={title} className="flex gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          <span>
            <span className="font-semibold text-ink">{t(title)}.</span>{" "}
            {t(body)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function FreeModelsCard({ on, onView }: { on: boolean; onView: (view: EngineTiersView) => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (includeFree: boolean) => {
    setBusy(true);
    setError(null);
    try {
      onView(await api<EngineTiersView>("/api/engine-tiers/include-free", { method: "PUT", body: JSON.stringify({ includeFree }) }));
      setAsking(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className={cn("-m-1 rounded-xl p-1", on && "bg-danger/10 ring-1 ring-danger/50")} data-free-models={on ? "on" : "off"}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-medium text-ink">{t("engineTiers.free.setting")}</span>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                  on ? "bg-danger text-white" : "bg-warning/15 text-warning",
                )}
              >
                <ShieldAlert size={12} aria-hidden />
                {t(on ? "engineTiers.free.onBadge" : "engineTiers.free.offBadge")}
              </span>
            </div>
            <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("engineTiers.free.settingDetail")}</div>
          </div>
          {/* Off is always one tap; on asks first. */}
          <Switch aria-label={t("engineTiers.free.setting")} checked={on} disabled={busy} onClick={() => (on ? void save(false) : setAsking(true))} />
        </div>
        <div className="mt-3 text-[12px] leading-relaxed text-ink-secondary">
          <FreeRiskList />
        </div>
        {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
      </div>
      <ConfirmDialog
        open={asking}
        tone="danger"
        icon={<ShieldAlert size={20} />}
        title={t("engineTiers.free.confirm.title")}
        body={<><p className="mb-3">{t("engineTiers.free.confirm.lead")}</p><FreeRiskList /></>}
        confirmLabel={t("engineTiers.free.confirm.action")}
        pending={busy}
        onCancel={() => setAsking(false)}
        onConfirm={() => void save(true)}
      />
    </Card>
  );
}
