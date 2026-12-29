// The sidebar's sort control: a small button beside the Chats | Teams |
// Channels switch that opens Manual / Recent / Alphabetical.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpDown, Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import {
  SIDEBAR_BOT_SORTS,
  setSidebarBotSort,
  sidebarBotSortSnapshot,
  subscribeSidebarBotSort,
  type SidebarBotSort,
} from "@/lib/sidebar-bot-sort";
import type { SidebarView } from "@/lib/sidebar-preferences";
import { SidebarViewSwitch } from "./SidebarViewSwitch";

/** The saved sort, shared by the menu and the Chats and Teams views. */
export function useSidebarBotSort(): SidebarBotSort {
  return useSyncExternalStore(subscribeSidebarBotSort, sidebarBotSortSnapshot, sidebarBotSortSnapshot);
}

/** The Chats | Teams | Channels switch with the sort button beside it. The
 * button is hidden on Channels, which lists team rooms, not bots. */
export function SidebarViewSortRow({ view, onChange }: { view: SidebarView; onChange: (view: SidebarView) => void }) {
  const sort = useSidebarBotSort();
  return (
    <div className="flex items-start gap-1">
      <div className="min-w-0 flex-1"><SidebarViewSwitch view={view} onChange={onChange} /></div>
      {view !== "channels" && <div className="mt-2"><SidebarBotSortMenu sort={sort} onChange={setSidebarBotSort} /></div>}
    </div>
  );
}

export const SIDEBAR_BOT_SORT_LABELS: Record<SidebarBotSort, LocaleKey> = {
  manual: "sidebar.sort.manual",
  recent: "sidebar.sort.recent",
  alphabetical: "sidebar.sort.alphabetical",
};

export function SidebarBotSortMenu({ sort, onChange }: { sort: SidebarBotSort; onChange: (sort: SidebarBotSort) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const label = t("sidebar.sort.aria", { mode: t(SIDEBAR_BOT_SORT_LABELS[sort]) });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const items = rootRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]");
    const checked = rootRef.current?.querySelector<HTMLButtonElement>("[role=menuitemradio][aria-checked=true]");
    (checked ?? items?.[0])?.focus();
  }, [open]);

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-sidebar-bot-sort={sort}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); }
        }}
        className={cn(
          "flex size-7 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60",
          open || sort !== "manual" ? "bg-raised text-ink" : "text-ink-secondary hover:bg-raised/60 hover:text-ink",
        )}
      >
        <ArrowUpDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={t("sidebar.sort.title")}
          onKeyDown={moveFocus}
          className="animate-pop-in absolute right-0 top-full z-40 mt-1 w-[180px] overflow-hidden rounded-xl border border-hairline/50 bg-menu py-1.5 shadow-2xl shadow-black/50"
        >
          <div className="px-3.5 pb-1 pt-0.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-secondary" aria-hidden="true">
            {t("sidebar.sort.title")}
          </div>
          {SIDEBAR_BOT_SORTS.map((option) => {
            const checked = option === sort;
            return (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                data-sidebar-bot-sort-option={option}
                onClick={() => {
                  onChange(option);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="flex w-full items-center gap-2 px-3.5 py-1.5 text-left text-[13px] text-ink outline-none hover:bg-raised/70 focus-visible:bg-raised/70"
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-accent">
                  {checked && <Check size={14} aria-hidden="true" />}
                </span>
                <span className="flex-1 truncate">{t(SIDEBAR_BOT_SORT_LABELS[option])}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
