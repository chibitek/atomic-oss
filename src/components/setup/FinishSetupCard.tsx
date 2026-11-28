// The gentle card for people who already use Atomic: the new setup is
// offered, never forced. Continue opens the wizard where they left off;
// "Not now" closes the card for good (Settings → Setup still has it).
import { Sparkles, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { primaryButton } from "./parts";

export function FinishSetupCard({ onContinue, onDismiss }: { onContinue: () => void; onDismiss: () => void }) {
  return (
    <aside
      role="complementary"
      aria-labelledby="finish-setup-title"
      className="fixed bottom-5 left-1/2 z-40 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-hairline/40 bg-panel/95 p-4 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.45)] backdrop-blur-xl"
    >
      <button type="button" onClick={onDismiss} aria-label={t("setup.card.notNow")} className="absolute right-3 top-3 rounded-md p-1 text-ink-secondary hover:bg-raised hover:text-ink">
        <X size={14} aria-hidden="true" />
      </button>
      <div className="flex items-start gap-3 pr-6">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
          <Sparkles size={17} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id="finish-setup-title" className="text-[14px] font-semibold text-ink">{t("setup.card.title")}</h2>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.card.body")}</p>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onDismiss} className="rounded-lg px-3 py-2 text-[13px] text-ink-secondary hover:bg-raised hover:text-ink">
          {t("setup.card.notNow")}
        </button>
        <button type="button" onClick={onContinue} className={primaryButton}>
          {t("setup.card.continue")}
        </button>
      </div>
    </aside>
  );
}
