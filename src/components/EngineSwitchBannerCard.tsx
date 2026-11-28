// Settings > Engines and tiers: what the person sees around a switch. "Show
// a banner when a turn switches engines" (src/lib/engine-switch.ts) is on by
// default and kept on this computer, as the iPhone keeps its own; the Jev
// answer check follows it.
import { useState } from "react";

import { t } from "@/lib/i18n";
import { engineSwitchBannerOn, setEngineSwitchBanner } from "@/lib/engine-switch";
import { Card, Switch } from "./SettingsPrimitives";
import { JevAnswerChecksCard } from "./JevAnswerChecksCard";
import { ConnectionRunOutCard } from "./ConnectionRunOutCard";
import { FreeModelsCard } from "./FreeModelsCard";
import type { EngineTiersView } from "../../shared/engine-tiers";

export function EngineSwitchBannerCard() {
  const [on, setOn] = useState(engineSwitchBannerOn);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("engineSwitch.setting")}</div>
          <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("engineSwitch.settingDetail")}</div>
        </div>
        <Switch
          aria-label={t("engineSwitch.setting")}
          checked={on}
          data-engine-switch-banner-setting
          onClick={() => {
            setEngineSwitchBanner(!on);
            setOn(!on);
          }}
        />
      </div>
    </Card>
  );
}

export function FailoverPreferenceCards({ view, onView }: { view: Pick<EngineTiersView, "includeFree" | "connectionRunOut">; onView: (view: EngineTiersView) => void }) {
  return (
    <>
      <EngineSwitchBannerCard />
      <ConnectionRunOutCard policy={view.connectionRunOut} onView={onView} />
      <FreeModelsCard on={Boolean(view.includeFree)} onView={onView} />
      <JevAnswerChecksCard />
    </>
  );
}
