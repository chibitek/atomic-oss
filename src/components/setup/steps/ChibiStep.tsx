// Step 11: "You're all set". A short summary of what is connected and what
// was skipped (Settings → Setup finishes the rest), then Chibi: the Chief of
// Staff and Primary Bot, whose name and picture are fixed. Finishing starts
// the guided tour, and Chibi says hello in the first chat.
import { CheckCircle2, CircleDashed, MinusCircle } from "lucide-react";
import { t } from "@/lib/i18n";
import type { ChecklistItem } from "@/lib/setup-wizard";
import type { Bot } from "@/state/store";
import { BotAvatar } from "../../Avatar";
import { stepLabel } from "../labels";

export function ChibiStep({ chibi, connected, items }: { chibi: Bot | null; connected: string[]; items: ChecklistItem[] }) {
  const skipped = items.filter((item) => item.status !== "done");
  return (
    <div className="flex flex-col">
      <div className="rounded-xl border border-hairline/40 bg-card px-3.5 py-3">
        <div className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.chibi.connectedTitle")}</div>
        {connected.length ? (
          <ul className="mt-1.5 space-y-1">
            {connected.map((name) => (
              <li key={name} className="flex items-center gap-2 text-[13px] text-ink">
                <CheckCircle2 size={14} className="shrink-0 text-success" aria-hidden="true" />
                {name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[13px] leading-relaxed text-ink">{t("setup.chibi.nothingConnected")}</p>
        )}
        {skipped.length > 0 && (
          <>
            <div className="mt-3 text-[11.5px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.chibi.laterTitle")}</div>
            <ul className="mt-1.5 space-y-1">
              {skipped.map((item) => (
                <li key={item.key} className="flex items-center gap-2 text-[12.5px] text-ink-secondary">
                  {item.status === "skipped" ? <MinusCircle size={13} aria-hidden="true" /> : <CircleDashed size={13} aria-hidden="true" />}
                  {stepLabel(item.screen)}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[12px] text-ink-secondary">{t("setup.chibi.laterHint")}</p>
          </>
        )}
      </div>
      <div className="mt-4 flex items-center gap-4 rounded-xl border border-hairline/40 bg-card p-3.5">
        {chibi && <BotAvatar bot={chibi} state="happy" size={56} />}
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-ink">{t("setup.chibi.meet")}</div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.chibi.intro")}</p>
        </div>
      </div>
    </div>
  );
}
