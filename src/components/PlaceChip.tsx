import { CalendarClock, Check, Globe, Monitor, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { readComputerPanelView, requestComputerPanelView, type ComputerPanelView } from "@/lib/computer-panel-view";
import { browserAvailable, builtInBrowserEnabled, terminalEnabled } from "@/lib/feature-flags";
import { t } from "@/lib/i18n";
import { instanceSupportsLocalComputer, localComputerSelectable } from "@/lib/local-computer";
import { effectivePlace, PLACES, placeLabelKey, type Place } from "@/lib/place";
import { useStore, type Bot, type Task } from "@/state/store";
import { useDesktopCapabilities } from "./DesktopCapabilities";
import { PlaceIcon } from "./PlaceIcon";

export type PlaceAvailability = Record<Place, boolean>;

/** The same reachability the Works on picker applies, so the chip never
 * offers a place the panel would grey out. */
export function usePlaceAvailability(bot: Bot): PlaceAvailability {
  const { state } = useStore();
  const { capabilities } = useDesktopCapabilities();
  const instance = state.instances.find((candidate) => candidate.instanceId === bot.modelSelection.instanceId);
  const computerMcp = instance?.capabilities?.computerMcp === true;
  const boxAgent = instance?.driverKind === "boxAgent";
  // Places the enrolled organisation disallows are never offered.
  const allowed = state.config?.managedPolicy?.computers ?? { thisComputer: true, localVm: true, box: true, vps: true };
  return {
    cloud: (bot.cloudBackend === "vps" ? computerMcp && !boxAgent : computerMcp || boxAgent) && (bot.cloudBackend === "vps" ? allowed.vps : allowed.box),
    vm: Boolean(instance?.snapshot?.state === "available" && computerMcp && !boxAgent) && allowed.localVm,
    local: localComputerSelectable({ capabilities, providerSupportsLocal: instanceSupportsLocalComputer(state.instances, bot) }) && allowed.thisComputer,
    browser: builtInBrowserEnabled(state.config) && browserAvailable(state.config) && instance?.capabilities?.browserMcp === true && !boxAgent,
  };
}

const DESCRIPTION: Record<Place, "computer.dest.cloudDesc" | "computer.dest.vmDesc" | "computer.dest.localDesc" | "computer.dest.browserDesc"> = {
  cloud: "computer.dest.cloudDesc", vm: "computer.dest.vmDesc", local: "computer.dest.localDesc", browser: "computer.dest.browserDesc",
};

type PanelTab = Extract<ComputerPanelView, "computer" | "routines" | "browser" | "terminal">;
const PANEL_TABS: { view: PanelTab; icon: typeof Monitor; label: "computer.tab.computer" | "computer.tab.routines" | "computer.tab.browser" | "computer.tab.terminal" }[] = [
  { view: "computer", icon: Monitor, label: "computer.tab.computer" },
  { view: "routines", icon: CalendarClock, label: "computer.tab.routines" },
  { view: "browser", icon: Globe, label: "computer.tab.browser" },
  { view: "terminal", icon: Terminal, label: "computer.tab.terminal" },
];

/** Bot's computer section under the place choices: one row that opens or
 * hides the panel, plus shortcuts straight to each of its tabs, so the
 * composer's computer icon governs both where the bot works and the panel. */
export function PlaceChipPanelSection({ bot, panelOpen, savedView, onOpen, onHide }: {
  bot: Bot;
  panelOpen: boolean;
  savedView: ComputerPanelView;
  onOpen: (view?: PanelTab) => void;
  onHide: () => void;
}) {
  const { state } = useStore();
  const browserShown = builtInBrowserEnabled(state.config) && bot.browser !== false
    && (browserAvailable(state.config) || state.config?.browserEngine?.installable === true);
  const shown = PANEL_TABS.filter(({ view }) => (view !== "browser" || browserShown) && (view !== "terminal" || terminalEnabled(state.config)));
  return (
    <div className="border-t border-hairline/20 px-2 py-1.5" data-testid="place-chip-panel">
      <button
        type="button"
        role="menuitem"
        aria-pressed={panelOpen}
        data-testid="place-chip-panel-toggle"
        onClick={() => (panelOpen ? onHide() : onOpen())}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-control/60"
      >
        <Monitor size={14} className="shrink-0 opacity-70" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[13px] text-ink">{panelOpen ? t("place.hidePanel") : t("chat.computer")}</span>
      </button>
      <div role="group" aria-label={t("place.panelViews")} className="grid grid-cols-2 gap-1 px-1 pb-1 pt-0.5">
        {shown.map(({ view, icon: Icon, label }) => {
          const current = panelOpen && savedView === view;
          return (
            <button
              key={view}
              type="button"
              role="menuitem"
              aria-pressed={current}
              data-testid={`place-chip-panel-${view}`}
              onClick={() => onOpen(view)}
              className={cn("flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px]", current ? "bg-control text-ink" : "text-ink-secondary hover:bg-control/60 hover:text-ink")}
            >
              <Icon size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{t(label)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Where this conversation works, always visible beside the send button.
 * Shows the effective place (the conversation's pin, else the bot's Works
 * on), pulses while a turn is acting there, and pins another place for this
 * conversation only. No confirmation card: choosing is the whole gesture. */
export function PlaceChip({ bot, task, live, disabled = false, onPin }: {
  bot: Bot;
  task?: Pick<Task, "surface"> | null;
  live: boolean;
  disabled?: boolean;
  onPin: (surface: Place | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const availability = usePlaceAvailability(bot);
  const effective = effectivePlace(bot, task);
  const pinned = Boolean(task?.surface);
  const off = effective === "off";
  const label = t(placeLabelKey(effective));
  const showLive = live && effective !== "off" && effective !== "auto";
  const title = off ? t("place.offHint") : disabled ? t("place.busy") : pinned ? t("place.pinnedHere") : t("place.fromBot");
  const placesLocked = disabled || off;
  const { state, dispatch } = useStore();

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  const choose = (surface: Place | null) => { setOpen(false); if (surface !== (task?.surface ?? null)) onPin(surface); };
  const botDefault = bot.computer ?? "auto";

  return (
    <div className="relative flex items-center" ref={wrapperRef}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("place.chipAria", { place: label })}
        title={placesLocked ? `${title}. ${t("chat.computer")}` : `${label} — ${title}`}
        data-locked={placesLocked || undefined}
        data-testid="place-chip"
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "relative flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-control hover:text-ink",
          pinned && "text-accent hover:text-accent",
        )}
      >
        <PlaceIcon place={effective} size={16} className="shrink-0 opacity-80" aria-hidden="true" />
        {showLive && <span className="absolute right-1.5 top-1.5 size-1.5 animate-pulse rounded-full bg-success" aria-label={t("place.live")} />}
      </button>
      {open && (
        <div role="menu" aria-label={t("place.chipTitle")} className="absolute bottom-full left-0 z-40 mb-2 w-[300px] overflow-hidden rounded-2xl border border-hairline/40 bg-raised shadow-2xl">
          <div className="border-b border-hairline/20 px-4 py-3 text-[14px] font-medium text-ink">{t("place.chipTitle")}</div>
          <div className="flex flex-col py-1.5">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={!pinned}
              disabled={placesLocked}
              onClick={() => choose(null)}
              className={cn("flex w-full items-start gap-3 px-4 py-2 text-left", placesLocked ? "cursor-not-allowed opacity-45" : "hover:bg-control/60", !pinned && "bg-control/40")}
            >
              <PlaceIcon place={botDefault} size={14} className="mt-0.5 shrink-0 opacity-70" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] text-ink">{t("place.followBot")}</span>
                <span className="block text-[11px] text-ink-secondary">{t("place.followBotDetail", { place: t(placeLabelKey(botDefault)) })}</span>
              </span>
              {!pinned && <Check size={14} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />}
            </button>
            {PLACES.map((place) => {
              const selected = task?.surface === place;
              const reachable = availability[place];
              return (
                <button
                  key={place}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={placesLocked || !reachable}
                  title={placesLocked ? title : reachable ? undefined : t("place.unavailable")}
                  onClick={() => choose(place)}
                  className={cn("flex w-full items-start gap-3 px-4 py-2 text-left", reachable && !placesLocked ? "hover:bg-control/60" : "cursor-not-allowed opacity-45", selected && "bg-control/40")}
                >
                  <PlaceIcon place={place} size={14} className="mt-0.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] text-ink">{t(placeLabelKey(place))}</span>
                    <span className="block text-[11px] text-ink-secondary">{reachable ? t(DESCRIPTION[place]) : t("place.unavailable")}</span>
                  </span>
                  {selected && <Check size={14} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <PlaceChipPanelSection
            bot={bot}
            panelOpen={state.computerOpen}
            savedView={readComputerPanelView(bot.id)}
            onOpen={(view) => {
              setOpen(false);
              if (view) requestComputerPanelView(bot.id, view);
              dispatch({ type: "toggleComputer", open: true });
            }}
            onHide={() => { setOpen(false); dispatch({ type: "toggleComputer", open: false }); }}
          />
        </div>
      )}
    </div>
  );
}
