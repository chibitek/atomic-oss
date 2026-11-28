import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { SidebarView } from "@/lib/sidebar-preferences";

const VIEWS: SidebarView[] = ["chats", "teams", "channels"];

/** Chats | Teams | Channels, under the search box. Arrow keys move between views,
 * like any radio group. */
export function SidebarViewSwitch({ view, onChange }: { view: SidebarView; onChange: (view: SidebarView) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label={t("sidebar.view.aria")}
      data-sidebar-view-switch={view}
      className="mt-2 grid grid-cols-3 gap-0.5 rounded-lg bg-inset/60 p-0.5"
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        const next = VIEWS[(VIEWS.indexOf(view) + direction + VIEWS.length) % VIEWS.length]!;
        onChange(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-sidebar-view="${next}"]`)?.focus();
      }}
    >
      {VIEWS.map((option) => {
        const selected = option === view;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            data-sidebar-view={option}
            onClick={() => onChange(option)}
            className={cn(
              "rounded-md px-2 py-1 text-[12px] font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60",
              selected ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink",
            )}
          >
            {option === "chats" ? t("sidebar.view.chats") : option === "teams" ? t("sidebar.view.teams") : t("sidebar.view.channels")}
          </button>
        );
      })}
    </div>
  );
}
