// MCP Marketplace, the first thing in Settings > Marketplace. It lists only
// what is really available: Atomic's featured official servers
// (shared/mcp-featured.ts, bundled brand icons, each URL checked), and the
// vendors' official connectors in the person's Claude account
// (MarketplaceDiscover.tsx). Community servers from the open MCP Registry
// are not offered: anyone can publish there, and Atomic cannot tell where
// they send data. A power user can still add any server by hand under MCP
// servers. Adding saves the server switched off through
// /api/mcp/registry/add; the MCP servers tab is where it gets tested and
// turned on. Atomic's threat scan reads each server before it is saved; a
// block verdict shows its findings on the card with a way to add it anyway.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Plus, Loader2, Search } from "lucide-react";
import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { featuredMcpIcon, MCP_FEATURED, type McpFeaturedServer } from "../../shared/mcp-featured";
import type { ThreatScanResult } from "../../shared/threat-scan";
import { ThreatScanVerdict, threatScanOf } from "./ThreatScanVerdict";
import { BestMatch, ClaudeAccountApps, RecommendedServices, useClaudeAccountConnectors } from "./MarketplaceDiscover";

/** What /api/mcp/servers lists, as much of it as matching needs. */
export interface ConfiguredMcpServer {
  name: string;
  url?: string;
  args?: string[];
}

export type AddOutcome =
  | { kind: "added"; name: string; threatScan?: ThreatScanResult }
  | { kind: "blocked"; error: string; threatScan: ThreatScanResult }
  | { kind: "error"; error: string };

type Api = typeof api;

/** Add a featured server ("featured:<id>") through /api/mcp/registry/add. */
export async function addMarketplaceServer(id: string, request: Api = api, overrideThreatScan = false): Promise<AddOutcome> {
  try {
    const body = await request<{ added: string; threatScan?: ThreatScanResult }>("/api/mcp/registry/add", {
      method: "POST",
      body: JSON.stringify({ id, ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
    });
    return body.threatScan && body.threatScan.verdict !== "clean"
      ? { kind: "added", name: body.added, threatScan: body.threatScan }
      : { kind: "added", name: body.added };
  } catch (error) {
    const threatScan = threatScanOf(error);
    const message = error instanceof Error ? error.message : String(error);
    return threatScan ? { kind: "blocked", error: message, threatScan } : { kind: "error", error: message };
  }
}

/** The configured server this card already is, if any: same remote URL
 * (directly or through the sign-in bridge) or same package. */
export function alreadyAddedName(
  configured: ConfiguredMcpServer[],
  target: { urls: string[]; packages: string[] },
): string | undefined {
  const norm = (value: string) => value.replace(/\/+$/, "").toLowerCase();
  const urls = new Set(target.urls.map(norm));
  const found = configured.find((server) => {
    if (server.url && urls.has(norm(server.url))) return true;
    return (server.args ?? []).some((arg) => urls.has(norm(arg))
      || target.packages.some((pkg) => arg === pkg || arg.startsWith(`${pkg}@`) || arg.startsWith(`${pkg}==`)));
  });
  return found?.name;
}

/** A soft tint from the name, for a letter tile when no icon loads. */
function tint(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 45%)`;
}

export function MarketplaceIcon({ src, name, className = "size-11" }: { src?: string; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img src={src} alt="" loading="lazy" className={cn("shrink-0 rounded-xl object-contain", className)} onError={() => setFailed(true)} />;
  }
  return (
    <div
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center rounded-xl text-[16px] font-semibold text-white", className)}
      style={{ backgroundColor: tint(name) }}
    >
      {(name.trim()[0] ?? "?").toUpperCase()}
    </div>
  );
}

type CardState =
  | { phase: "idle" }
  | { phase: "adding" }
  | { phase: "added"; name: string; threatScan?: ThreatScanResult }
  | { phase: "error"; error: string; threatScan?: ThreatScanResult };

/** A card's error line, and when the threat scan stopped the add, its
 * findings and the way to add it anyway. */
function CardError({ state, onAddAnyway }: { state: Extract<CardState, { phase: "error" }>; onAddAnyway?: () => void }) {
  return (
    <>
      <p role="alert" className="mt-2 text-[11.5px] text-danger">{state.error}</p>
      {state.threatScan && <ThreatScanVerdict result={state.threatScan} />}
      {state.threatScan && onAddAnyway && (
        <button type="button" onClick={onAddAnyway} className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-[12px] font-semibold text-white">
          {t("threatScan.addAnyway")}
        </button>
      )}
    </>
  );
}

function AddedRow({ onOpenMcp }: { onOpenMcp: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span role="status" className="flex items-center gap-1 text-[12px] font-medium text-success">
        <Check size={13} /> {t("mcpMarket.added")}
      </span>
      <button
        type="button"
        onClick={onOpenMcp}
        className="rounded-full bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:opacity-90"
      >
        {t("mcpMarket.openMcp")}
      </button>
    </div>
  );
}

export function AddButton({ name, busy, onClick, large = false }: { name: string; busy: boolean; onClick: () => void; large?: boolean }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      aria-label={t("mcpMarket.addAria", { name })}
      className={cn(
        "flex items-center justify-center gap-1.5 rounded-full bg-accent font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50",
        large ? "min-w-[92px] px-4 py-2 text-[13px]" : "min-w-[76px] px-3 py-1.5 text-[12.5px]",
      )}
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : <><Plus size={14} />{t("mcpMarket.add")}</>}
    </button>
  );
}

export function FeaturedCard({
  server, state, onAdd, onOpenMcp, onAddAnyway,
}: {
  server: McpFeaturedServer;
  state: CardState;
  onAdd: () => void;
  onOpenMcp: () => void;
  onAddAnyway?: () => void;
}) {
  return (
    <div className="flex flex-col rounded-2xl border border-hairline/50 bg-card/80 p-4 shadow-sm shadow-black/5 backdrop-blur-sm transition-colors hover:border-hairline">
      <div className="flex items-start gap-3">
        <MarketplaceIcon src={featuredMcpIcon(server.id)} name={server.name} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold text-ink">{server.name}</div>
          <span className="mt-1 inline-block rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">
            {t(`mcpMarket.category.${server.category}` as LocaleKey)}
          </span>
        </div>
      </div>
      <p className="mt-2.5 min-h-[34px] flex-1 text-[12.5px] leading-snug text-ink-secondary">{server.description}</p>
      <div className="mt-3">
        {state.phase === "added" ? (
          <AddedRow onOpenMcp={onOpenMcp} />
        ) : (
          <AddButton name={server.name} busy={state.phase === "adding"} onClick={onAdd} large />
        )}
        {state.phase === "error" && <CardError state={state} onAddAnyway={onAddAnyway} />}
        {state.phase === "added" && state.threatScan && <ThreatScanVerdict result={state.threatScan} compact />}
      </div>
    </div>
  );
}

export function McpMarketplace({
  query, onQueryChange, onOpenMcp, request = api, claudeSwitch,
}: {
  /** "Also use my Claude Code MCP servers", shown with the Claude-account apps. */
  claudeSwitch?: ReactNode;
  query: string;
  onQueryChange: (value: string) => void;
  /** Jump to the MCP servers tab to test and switch on what was added. */
  onOpenMcp: () => void;
  request?: Api;
}) {
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [configured, setConfigured] = useState<ConfiguredMcpServer[]>([]);
  const claudeConnectors = useClaudeAccountConnectors(request);

  const setCard = useCallback((key: string, state: CardState) => setCards((current) => ({ ...current, [key]: state })), []);

  useEffect(() => {
    let alive = true;
    request<{ servers?: ConfiguredMcpServer[] }>("/api/mcp/servers")
      .then((body) => alive && setConfigured(body.servers ?? []))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [request]);

  /** Which cards were blocked, so "Add anyway" repeats exactly that add. */
  const blocked = useRef<Set<string>>(new Set());

  const add = async (server: McpFeaturedServer, overrideThreatScan = false) => {
    const key = `featured:${server.id}`;
    setCard(key, { phase: "adding" });
    const outcome = await addMarketplaceServer(key, request, overrideThreatScan);
    if (outcome.kind === "added") {
      blocked.current.delete(key);
      setCard(key, outcome.threatScan ? { phase: "added", name: outcome.name, threatScan: outcome.threatScan } : { phase: "added", name: outcome.name });
      setConfigured((current) => [...current, { name: outcome.name }]);
    } else if (outcome.kind === "blocked") {
      blocked.current.add(key);
      setCard(key, { phase: "error", error: outcome.error, threatScan: outcome.threatScan });
    } else {
      setCard(key, { phase: "error", error: outcome.error || server.name });
    }
  };

  const stateFor = (server: McpFeaturedServer): CardState => {
    const state = cards[`featured:${server.id}`];
    if (state && state.phase !== "idle") return state;
    const existing = alreadyAddedName(configured, { urls: [server.url], packages: [] });
    return existing ? { phase: "added", name: existing } : { phase: "idle" };
  };

  const featuredCard = (server: McpFeaturedServer) => (
    <FeaturedCard
      key={server.id}
      server={server}
      state={stateFor(server)}
      onAdd={() => void add(server)}
      onOpenMcp={onOpenMcp}
      onAddAnyway={() => blocked.current.has(`featured:${server.id}`) && void add(server, true)}
    />
  );
  const compactAdd = (server: McpFeaturedServer) => {
    const state = stateFor(server);
    return state.phase === "added"
      ? <span className="inline-flex items-center gap-1 text-[12px] font-medium text-success"><Check size={13} />{t("mcpMarket.addedShort")}</span>
      : <AddButton name={server.name} busy={state.phase === "adding"} onClick={() => void add(server)} />;
  };

  return (
    <div>
      <label className="mb-6 flex h-11 w-full items-center gap-2.5 rounded-xl border border-hairline/50 bg-raised/70 px-3.5 sm:max-w-[480px]">
        <Search size={17} className="shrink-0 text-ink-secondary" />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t("mcpMarket.search.officialPlaceholder")}
          aria-label={t("mcpMarket.search.officialPlaceholder")}
          className="min-w-0 flex-1 bg-transparent text-[14px] text-ink placeholder:text-ink-secondary focus:outline-none"
        />
      </label>
      <BestMatch query={query} data={claudeConnectors} renderFeatured={featuredCard} />
      <RecommendedServices data={claudeConnectors} renderAdd={compactAdd} />
      <section aria-labelledby="mcp-featured-title">
        <h3 id="mcp-featured-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.featured.title")}</h3>
        <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.featured.subtitle")}</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {MCP_FEATURED.map(featuredCard)}
        </div>
      </section>

      <ClaudeAccountApps data={claudeConnectors} claudeSwitch={claudeSwitch} />
      <p className="mt-8 max-w-[640px] text-[12px] leading-relaxed text-ink-secondary" data-testid="marketplace-official-note">
        {t("mcpMarket.officialOnly")}{" "}
        <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={onOpenMcp}>{t("mcpMarket.officialOnlyLink")}</button>
      </p>
    </div>
  );
}
