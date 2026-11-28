import { appVersion } from "@/lib/app-links";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { inAppFeedbackAvailable, openFeedback } from "@/lib/feedback";

/** Which build this is, at a glance, so a bug report or an update check
 * never needs a trip to About. */
export function SidebarVersion({ centered = false }: { centered?: boolean }) {
  // A small Feedback button shares the version row (wide sidebar, desktop
  // app only): the version is what a report needs, and the button is always
  // in reach without opening a menu.
  const feedback = !centered && inAppFeedbackAvailable();
  return (
    <div
      className={cn(
        "pt-1 text-[10px] leading-none text-ink-secondary",
        centered ? "text-center" : "flex items-center justify-between gap-2 px-3",
      )}
      data-testid="sidebar-version"
    >
      <span className="select-text">{t("sidebar.version", { version: appVersion() })}</span>
      {feedback && (
        <button
          type="button"
          onClick={() => openFeedback("bug")}
          aria-label={t("sidebar.feedbackAria")}
          title={t("sidebar.feedbackAria")}
          className="rounded px-1 py-0.5 text-[10px] leading-none text-ink-secondary hover:bg-raised/50 hover:text-ink"
        >
          {t("sidebar.feedback")}
        </button>
      )}
    </div>
  );
}
