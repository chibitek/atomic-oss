// Settings > Marketplace and the Plugins window: the MCP Marketplace, which
// offers only vendors' own official MCP servers and the person's Claude
// account connectors. Apps connect through the vendor's own MCP server.
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useStore } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { ClaudeMcpSwitch, McpServersPanel } from "./McpServersPanel";
import { McpMarketplace } from "./McpMarketplace";

/** The Marketplace: vendors' official MCP servers and the person's Claude
 * account connectors. The Plugins window and Settings > Marketplace both
 * render it; `embedded` drops the window's own padding and scroller, because
 * Settings has its own. */
export function MarketplaceBody({
  onOpenMcp,
  embedded = false,
}: {
  onOpenMcp: () => void;
  embedded?: boolean;
}) {
  const { state, dispatch } = useStore();
  const [search, setSearch] = useState(() => state.marketplaceSearch?.query ?? "");
  // A bot's Marketplace card (open_marketplace) pre-fills the search; each
  // click carries a new nonce, so the same card applies it again.
  const marketplaceNonce = state.marketplaceSearch?.nonce;
  useEffect(() => {
    if (marketplaceNonce !== undefined) setSearch(state.marketplaceSearch?.query ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request re-applies
  }, [marketplaceNonce]);

  return (
    <div className={embedded ? "min-w-0" : "min-h-0 flex-1 overflow-y-auto px-6 pb-7 pt-5 sm:px-8"}>
      <p className="mb-5 text-[12.5px] leading-relaxed text-ink-secondary" data-marketplace-note>
        {t("mcpMarket.addonsNoteMarketplace")}{" "}
        <button
          type="button"
          className="font-medium text-accent underline-offset-2 hover:underline"
          onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "addons" })}
        >
          {t("mcpMarket.addonsLink")}
        </button>
      </p>
      <McpMarketplace
        query={search}
        onQueryChange={setSearch}
        onOpenMcp={onOpenMcp}
        claudeSwitch={<ClaudeMcpSwitch />}
      />
    </div>
  );
}

/** The Plugins window. Settings > Marketplace is the primary home for the
 * same content; this window stays for the guided tour and older links. */
export function PluginsPanel() {
  const { state, dispatch } = useStore();
  const dialogRef = useRef<HTMLDivElement>(null);
  const surface = state.pluginsSurface;
  const close = () => dispatch({ type: "togglePlugins", open: false });

  useEffect(() => {
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );

    (dialog?.querySelector<HTMLElement>("input") ?? focusable()[0] ?? dialog)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dispatch({ type: "togglePlugins", open: false });
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items.at(-1)!;
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      returnFocus?.focus();
    };
  }, [dispatch]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px] sm:p-6"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <div
        ref={dialogRef}
        data-tour="apps-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugins-title"
        tabIndex={-1}
        className="animate-pop-in flex h-[min(780px,calc(100dvh-2rem))] w-full max-w-[1040px] flex-col overflow-hidden rounded-[24px] border border-hairline/50 bg-panel shadow-2xl shadow-black/50"
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-3 pt-6 sm:px-8 sm:pt-7">
          <div>
            <h2 id="plugins-title" className="text-[22px] font-semibold tracking-[-0.01em] text-ink">{t("connectors.title")}</h2>
            <p className="mt-1 text-[13px] text-ink-secondary">{t("connectors.subtitle")}</p>
          </div>
          <button data-tour="apps-close"
            onClick={close}
            aria-label={t("connectors.closeAria")}
            className="rounded-lg p-2 text-ink-secondary hover:bg-raised hover:text-ink"
          >
            <X size={21} />
          </button>
        </header>

        <div className="border-b border-hairline/40 px-6 sm:px-8">
          <div className="flex gap-6" role="tablist" aria-label={t("connectors.typeAria")}>
            {(["apps", "mcp"] as const).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={surface === item}
                onClick={() => dispatch({ type: "togglePlugins", open: true, surface: item })}
                className={cn(
                  "border-b-2 px-0.5 pb-3 pt-1 text-[13.5px] font-medium transition-colors",
                  surface === item ? "border-accent text-ink" : "border-transparent text-ink-secondary hover:text-ink",
                )}
              >
                {item === "apps" ? t("connectors.tab.marketplace") : t("connectors.tab.mcp")}
              </button>
            ))}
          </div>
        </div>

        {surface === "apps" ? (
          <MarketplaceBody onOpenMcp={() => dispatch({ type: "togglePlugins", open: true, surface: "mcp" })} />
        ) : (
          <McpServersPanel />
        )}
      </div>
    </div>
  );
}
