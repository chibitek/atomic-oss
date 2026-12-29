// Settings > Engines and tiers: the automatic fallback order.
import { Card } from "./SettingsPrimitives";

export function ConnectionRunOutCard() {
  return (
    <Card>
      <div className="text-[14px] font-medium text-ink">Automatic fallback</div>
      <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">
        Atomic tries your subscriptions by model class, then suitable local models, then pay-per-use keys.
        Free providers run only when you choose one. Paused keys stay paused, and Private Bot cost confirmations still apply.
      </div>
    </Card>
  );
}
