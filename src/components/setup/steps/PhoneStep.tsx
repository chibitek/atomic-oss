// Step 10 (optional): the iPhone. The same pairing flow as Settings → Remote
// access, plus the one thing people trip over: away from this Mac's Wi-Fi,
// the iPhone reaches the Mac through Tailscale, which must be on both.
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import { PhoneSetupFlow } from "../../PhoneSetupFlow";
import { ExternalButton, WhatIsThis } from "../parts";

export const TAILSCALE_IPHONE_URL = "https://apps.apple.com/us/app/tailscale/id1470499037";
export const TAILSCALE_MAC_URL = "https://apps.apple.com/us/app/tailscale/id1475387142";

export function TailscaleNote() {
  return (
    <div className="mt-3 rounded-xl border border-hairline/40 bg-card px-3.5 py-3">
      <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.phone.tailscale")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <ExternalButton href={TAILSCALE_IPHONE_URL} label={t("setup.phone.tailscaleIphone")} />
        <ExternalButton href={TAILSCALE_MAC_URL} label={t("setup.phone.tailscaleMac")} />
      </div>
    </div>
  );
}

export function PhoneStep({ onPaired, onSkip }: { onPaired: () => void; onSkip: () => void }) {
  const { state } = useStore();
  return (
    <div className="flex min-h-0 flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.phone.intro")}</p>
      <TailscaleNote />
      <div className="mt-3 min-h-0">
        <PhoneSetupFlow variant="onboarding" compactHeader profileEmail={state.config?.profile?.email ?? ""} onSkip={onSkip} onComplete={onPaired} />
      </div>
      <WhatIsThis>
        <p>{t("setup.phone.what")}</p>
      </WhatIsThis>
    </div>
  );
}
