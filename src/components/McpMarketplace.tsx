// MCP Marketplace, the first thing in Settings > Marketplace. It lists
// Atomic's featured official servers (shared/mcp-featured.ts, bundled brand
// icons, each URL checked), the vendors' official connectors in the person's
// Claude account (MarketplaceDiscover.tsx), and a search over the public MCP
// Registry (registry.modelcontextprotocol.io, restored 2026-12-21 at Erick's
// request). Registry matches that are featured servers are labelled
// Official; every other registry entry is labelled Community, because anyone
// can publish there and Atomic has not verified it. Adding saves the server
// switched off through /api/mcp/registry/add, then tries it at once and turns
// it on when it answers (connectMarketplaceServer). Atomic's threat scan reads each server
// before it is saved; a block verdict shows its findings on the card with a
// way to add it anyway. A power user can still add any server by hand under
// MCP servers.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Plus, Loader2, Search } from "lucide-react";
import { api } from "@/state/store";
import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { CHIEOS_MCP_SERVERS, featuredMcpIcon, MCP_FEATURED, type McpFeaturedServer } from "../../shared/mcp-featured";
import type { ThreatScanResult } from "../../shared/threat-scan";
import { ThreatScanVerdict, threatScanOf } from "./ThreatScanVerdict";
import { ServiceBotPicker } from "./ServiceBotPicker";
import { BestMatch, ClaudeAccountApps, RecommendedServices, useClaudeAccountConnectors } from "./MarketplaceDiscover";
import { RegistrySection, type MarketplaceInput } from "./MarketplaceRegistry";

/** What /api/mcp/servers lists, as much of it as matching needs. */
export interface ConfiguredMcpServer {
  name: string;
  url?: string;
  args?: string[];
  enabled?: boolean;
}

export type AddOutcome =
  | { kind: "added"; name: string; threatScan?: ThreatScanResult }
  | { kind: "blocked"; error: string; threatScan: ThreatScanResult }
  | { kind: "error"; error: string };

type Api = typeof api;

/** Add a featured ("featured:<id>") or registry server through /api/mcp/registry/add. */
export async function addMarketplaceServer(id: string, request: Api = api, overrideThreatScan = false, values: Record<string, string> = {}): Promise<AddOutcome> {
  try {
    const body = await request<{ added: string; threatScan?: ThreatScanResult }>("/api/mcp/registry/add", {
      method: "POST",
      body: JSON.stringify({ id, ...(Object.keys(values).length ? { values } : {}), ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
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

/** How an added server stands: being tried, on for bots, or saved but off.
 * `tools` is known only right after it was connected here. */
export type ServerLink =
  | { state: "connecting" }
  | { state: "on"; tools?: number }
  | { state: "off"; error?: string; threatScan?: ThreatScanResult };

/** Adding is the person's word to use the server, so it is tried right away
 * (their browser opens when it needs a sign-in) and switched on when it
 * answers. One that does not answer stays saved and off, with the reason. */
export async function connectMarketplaceServer(name: string, request: Api = api, overrideThreatScan = false): Promise<Exclude<ServerLink, { state: "connecting" }>> {
  try {
    const probe = await request<{ ok: boolean; error?: string; tools?: unknown[]; threatScan?: ThreatScanResult }>(`/api/mcp/servers/${name}/test`, { method: "POST" });
    if (!probe.ok) return { state: "off", error: probe.error };
    if (probe.threatScan?.verdict === "block" && !overrideThreatScan) return { state: "off", threatScan: probe.threatScan };
    await request(`/api/mcp/servers/${name}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: true, ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
    });
    return { state: "on", tools: probe.tools?.length ?? 0 };
  } catch (error) {
    const threatScan = threatScanOf(error);
    return { state: "off", error: error instanceof Error ? error.message : String(error), ...(threatScan ? { threatScan } : {}) };
  }
}

/** The configured server this card already is, if any: same remote URL
 * (directly or through the sign-in bridge) or same package. */
export function alreadyAdded(
  configured: ConfiguredMcpServer[],
  target: { urls: string[]; packages: string[] },
): ConfiguredMcpServer | undefined {
  const norm = (value: string) => value.replace(/\/+$/, "").toLowerCase();
  const urls = new Set(target.urls.map(norm));
  return configured.find((server) => {
    if (server.url && urls.has(norm(server.url))) return true;
    return (server.args ?? []).some((arg) => urls.has(norm(arg))
      || target.packages.some((pkg) => arg === pkg || arg.startsWith(`${pkg}@`) || arg.startsWith(`${pkg}==`)));
  });
}

/** The card of a server that is already configured. */
export function addedState(server: ConfiguredMcpServer): CardState {
  return { phase: "added", name: server.name, link: { state: server.enabled ? "on" : "off" } };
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

export type CardState =
  | { phase: "idle" }
  | { phase: "adding" }
  | { phase: "form"; inputs: MarketplaceInput[]; values: Record<string, string>; error?: string }
  | { phase: "added"; name: string; link: ServerLink; threatScan?: ThreatScanResult }
  | { phase: "error"; error: string; threatScan?: ThreatScanResult };

/** A card's error line, and when the threat scan stopped the add, its
 * findings and the way to add it anyway. */
export function CardError({ state, onAddAnyway }: { state: Extract<CardState, { phase: "error" }>; onAddAnyway?: () => void }) {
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

export function AddedRow({ name, server, link, onConnect, onOpenMcp }: {
  name: string;
  /** Its name in Settings > MCP servers. */
  server: string;
  link: ServerLink;
  /** Try it (again) and switch it on; `anyway` after a threat scan block. */
  onConnect: (anyway?: boolean) => void;
  onOpenMcp: () => void;
}) {
  if (link.state === "connecting") {
    return (
      <span role="status" className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
        <Loader2 size={13} className="shrink-0 animate-spin" /> {t("mcpMarket.connecting")}
      </span>
    );
  }
  const manage = (
    <button type="button" onClick={onOpenMcp} className="text-[12px] font-medium text-accent underline-offset-2 hover:underline">
      {t("mcpMarket.manage")}
    </button>
  );
  if (link.state === "on") {
    return (
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span role="status" className="flex items-center gap-1 text-[12px] font-medium text-success">
            <Check size={13} /> {link.tools ? t("mcpMarket.connectedTools", { count: link.tools }) : t("mcpMarket.connected")}
          </span>
          {manage}
        </div>
        {link.tools !== undefined && <ServiceBotPicker name={server} label={name} />}
      </div>
    );
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span role="status" className="text-[12px] text-ink-secondary">{t("mcpMarket.added")}</span>
        <button
          type="button"
          onClick={() => onConnect()}
          aria-label={t("mcpMarket.connectAria", { name })}
          className="rounded-full bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:opacity-90"
        >
          {t("mcpMarket.connect")}
        </button>
        {manage}
      </div>
      {link.error && <p role="alert" className="mt-2 text-[11.5px] text-danger">{link.error}</p>}
      {link.threatScan && (
        <>
          <ThreatScanVerdict result={link.threatScan} />
          <button type="button" onClick={() => onConnect(true)} className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-[12px] font-semibold text-white">
            {t("threatScan.enableAnyway")}
          </button>
        </>
      )}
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
  server, state, onAdd, onConnect, onOpenMcp, onAddAnyway,
}: {
  server: McpFeaturedServer;
  state: CardState;
  onAdd: () => void;
  onConnect: (name: string, anyway?: boolean) => void;
  onOpenMcp: () => void;
  onAddAnyway?: () => void;
}) {
  return (
    <div className="flex flex-col rounded-2xl border border-hairline/50 bg-card/80 p-4 shadow-sm shadow-black/5 backdrop-blur-sm transition-colors hover:border-hairline">
      <div className="flex items-start gap-3">
        <MarketplaceIcon src={featuredMcpIcon(server.id)} name={server.name} />
        <div className="min-w-0 flex-1">
          <div className={cn(FULL_NAME_CLASS, "text-[14px] font-semibold text-ink")} data-mcp-name>{server.name}</div>
          <span className="mt-1 inline-block rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">
            {t(`mcpMarket.category.${server.category}` as LocaleKey)}
          </span>
        </div>
      </div>
      <p className="mt-2.5 min-h-[34px] flex-1 text-[12.5px] leading-snug text-ink-secondary">{server.description}</p>
      <div className="mt-3">
        {state.phase === "added" ? (
          <AddedRow name={server.name} server={state.name} link={state.link} onConnect={(anyway) => onConnect(state.name, anyway)} onOpenMcp={onOpenMcp} />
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

  /** Which featured cards were blocked, so "Add anyway" repeats that add. */
  const blocked = useRef<Set<string>>(new Set());

  const connect = async (key: string, name: string, anyway = false, threatScan?: ThreatScanResult) => {
    const card = { phase: "added" as const, name, ...(threatScan ? { threatScan } : {}) };
    setCard(key, { ...card, link: { state: "connecting" } });
    setCard(key, { ...card, link: await connectMarketplaceServer(name, request, anyway) });
  };

  const add = async (server: McpFeaturedServer, overrideThreatScan = false) => {
    const key = `featured:${server.id}`;
    setCard(key, { phase: "adding" });
    const outcome = await addMarketplaceServer(key, request, overrideThreatScan);
    if (outcome.kind === "added") {
      blocked.current.delete(key);
      setConfigured((current) => [...current, { name: outcome.name }]);
      await connect(key, outcome.name, overrideThreatScan, outcome.threatScan);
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
    const existing = alreadyAdded(configured, { urls: [server.url], packages: [] });
    return existing ? addedState(existing) : { phase: "idle" };
  };

  const featuredCard = (server: McpFeaturedServer) => (
    <FeaturedCard
      key={server.id}
      server={server}
      state={stateFor(server)}
      onAdd={() => void add(server)}
      onConnect={(name, anyway) => void connect(`featured:${server.id}`, name, anyway)}
      onOpenMcp={onOpenMcp}
      onAddAnyway={() => blocked.current.has(`featured:${server.id}`) && void add(server, true)}
    />
  );
  const compactAdd = (server: McpFeaturedServer) => {
    const state = stateFor(server);
    if (state.phase === "added" && (state.link.state !== "on" || state.link.tools !== undefined)) {
      return <AddedRow name={server.name} server={state.name} link={state.link} onConnect={(anyway) => void connect(`featured:${server.id}`, state.name, anyway)} onOpenMcp={onOpenMcp} />;
    }
    return state.phase === "added"
      ? <span className="inline-flex items-center gap-1 text-[12px] font-medium text-success"><Check size={13} />{t("mcpMarket.connected")}</span>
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
      <section aria-labelledby="mcp-chieos-title" className="mb-9" data-testid="marketplace-chieos">
        <h3 id="mcp-chieos-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.chieos.title")}</h3>
        <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.chieos.subtitle")}</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {CHIEOS_MCP_SERVERS.map(featuredCard)}
        </div>
      </section>
      <RecommendedServices data={claudeConnectors} renderAdd={compactAdd} />
      <section aria-labelledby="mcp-featured-title">
        <h3 id="mcp-featured-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.featured.title")}</h3>
        <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.featured.subtitle")}</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {MCP_FEATURED.filter((server) => server.category !== "chieos").map(featuredCard)}
        </div>
      </section>

      <RegistrySection query={query} request={request} configured={configured} onAdded={(name) => setConfigured((current) => [...current, { name }])} onOpenMcp={onOpenMcp} />

      <ClaudeAccountApps data={claudeConnectors} claudeSwitch={claudeSwitch} />
      <p className="mt-8 max-w-[640px] text-[12px] leading-relaxed text-ink-secondary" data-testid="marketplace-official-note">
        {t("mcpMarket.officialOnly")}{" "}
        <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={onOpenMcp}>{t("mcpMarket.officialOnlyLink")}</button>
      </p>
    </div>
  );
}
