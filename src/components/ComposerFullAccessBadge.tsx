import { useId } from "react";
import { Zap } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { COMPOSER_POPOVER_ANCHOR, COMPOSER_POPOVER_PANEL, useComposerPopover } from "./ComposerPopover";

/** Shown in the composer only while full access is on for this conversation:
 * a solid amber disc with a bolt cut out of it, the one filled mark in a row
 * of outline icons, so it is seen at a glance without a text label. It opens a
 * short note on what that means and where it was turned on. With full access
 * off there is nothing here at all. */
export function ComposerFullAccessBadge({ botName, workspaceOverride, defaultOpen = false }: {
  botName: string;
  /** Workspace GOD MODE covers this bot, rather than the bot's own level. */
  workspaceOverride: boolean;
  defaultOpen?: boolean;
}) {
  const id = useId();
  const { open, setOpen, anchorRef, triggerRef, onBlur } = useComposerPopover(defaultOpen);
  return (
    <div ref={anchorRef} className={COMPOSER_POPOVER_ANCHOR} onBlur={onBlur}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-popover` : undefined}
        aria-label={t("fullAccess.badgeAria")}
        title={t("fullAccess.title")}
        data-testid="composer-full-access-badge"
        onClick={() => setOpen((value) => !value)}
        className="group flex size-8 shrink-0 items-center justify-center rounded-full"
      >
        {/* The fill is the warning colour and the bolt is the composer's own
            ground, the pair the contrast check measures. The halo is the gold
            of the composer's goal glow. */}
        <span className="flex size-7 items-center justify-center rounded-full bg-warning text-composer shadow-[0_0_8px_0_rgba(255,170,0,0.55)] group-hover:brightness-110">
          <Zap size={15} fill="currentColor" aria-hidden="true" />
        </span>
      </button>
      {open && (
        <div id={`${id}-popover`} role="dialog" aria-label={t("fullAccess.title")} className={cn(COMPOSER_POPOVER_PANEL, "w-[19rem] p-4")}>
          <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
            <Zap size={15} fill="currentColor" className="shrink-0 text-warning" aria-hidden="true" />
            {t("fullAccess.title")}
          </div>
          <p className="mt-1.5 text-[12.5px] leading-snug text-ink">{t("fullAccess.body", { name: botName })}</p>
          <p className="mt-1.5 text-[12px] leading-snug text-ink-secondary">
            {t(workspaceOverride ? "fullAccess.workspace" : "fullAccess.bot")}
          </p>
        </div>
      )}
    </div>
  );
}
