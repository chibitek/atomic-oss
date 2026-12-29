// Public MCP Registry browsing for Settings > Marketplace: search
// registry.modelcontextprotocol.io and add a server without the manual
// custom-server path. Featured matches are labelled Official; every other
// entry is Community (anyone can publish, Atomic has not verified it). Adds
// go through /api/mcp/registry/add, so the server-side threat scan, the
// organisation policy check and the switched-off save all apply exactly as
// they do for featured servers. With nothing typed it lists the registry
// itself, page by page.
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Globe, HardDrive, Loader2, WifiOff } from "lucide-react";
import { api, ApiError } from "@/state/store";
import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { ThreatScanResult } from "../../shared/threat-scan";
import { ThreatScanVerdict } from "./ThreatScanVerdict";
import {
  AddButton, addedState, AddedRow, addMarketplaceServer, alreadyAdded, CardError, connectMarketplaceServer, MarketplaceIcon,
  type CardState, type ConfiguredMcpServer,
} from "./McpMarketplace";

type Api = typeof api;

export interface MarketplaceInput {
  kind: "env" | "header" | "url" | "arg";
  name: string;
  description?: string;
  required: boolean;
  secret: boolean;
  default?: string;
  choices?: string[];
}

/** GET /api/mcp/registry, one card (server/mcp-public-registry.ts RegistryServer). */
export interface MarketplaceServer {
  id: string;
  name: string;
  title: string;
  description: string;
  publisher: string;
  version: string;
  repositoryUrl?: string;
  websiteUrl?: string;
  remotes: Array<{ type: "http" | "sse"; url: string }>;
  packages: Array<{ registryType: string; identifier: string; version?: string }>;
  iconUrl?: string;
  featured?: string;
  official: boolean;
  install: "remote" | "npm" | "pypi" | "docker" | null;
  inputs: MarketplaceInput[];
}

export function registryQueryPath(search: string, cursor?: string): string {
  const params = new URLSearchParams();
  if (search.trim()) params.set("search", search.trim());
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return `/api/mcp/registry${query ? `?${query}` : ""}`;
}

/** The id POST /api/mcp/registry/add takes for a registry card, and the key
 * its card state is kept under: a featured service found by search shares
 * its featured card's state. */
export function addId(server: Pick<MarketplaceServer, "id" | "featured" | "install" | "inputs">): string {
  return server.featured && server.install === "remote" && server.inputs.length === 0 ? `featured:${server.featured}` : server.id;
}

const INPUT_CLASS = "mt-1 w-full rounded-lg border border-hairline/60 bg-raised px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent";

/** What the form starts with: the values an author gave as defaults. */
export function startingValues(inputs: MarketplaceInput[]): Record<string, string> {
  return Object.fromEntries(inputs.flatMap((item) => (item.default && !item.secret ? [[item.name, item.default]] : [])));
}

export function InputsForm({
  title, state, onChange, onSubmit, onCancel,
}: {
  title: string;
  state: Extract<CardState, { phase: "form" }>;
  onChange: (values: Record<string, string>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="mt-3 rounded-xl border border-hairline/60 bg-raised/40 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="text-[12.5px] font-medium text-ink">{t("mcpMarket.inputs.title", { name: title })}</div>
      <div className="mt-2 grid gap-2.5">
        {state.inputs.map((item) => (
          <label key={`${item.kind}:${item.name}`} className="block">
            <span className="font-mono text-[11.5px] text-ink">{item.name}</span>
            {!item.required && <span className="ml-1.5 text-[11px] text-ink-secondary">{t("mcpMarket.inputs.optional")}</span>}
            {item.description && <span className="mt-0.5 block text-[11.5px] text-ink-secondary">{item.description}</span>}
            {item.choices?.length ? (
              <select
                required={item.required}
                value={state.values[item.name] ?? ""}
                onChange={(event) => onChange({ ...state.values, [item.name]: event.target.value })}
                className={INPUT_CLASS}
              >
                {!state.values[item.name] && <option value="" />}
                {item.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            ) : (
              <input
                type={item.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                required={item.required}
                value={state.values[item.name] ?? ""}
                onChange={(event) => onChange({ ...state.values, [item.name]: event.target.value })}
                className={INPUT_CLASS}
              />
            )}
          </label>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-ink-secondary">{t("mcpMarket.inputs.note")}</p>
      {state.error && <p role="alert" className="mt-2 text-[11.5px] text-danger">{state.error}</p>}
      <div className="mt-2.5 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg px-3 py-1.5 text-[12px] text-ink-secondary hover:text-ink">
          {t("mcpMarket.cancel")}
        </button>
        <button type="submit" className="rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-ink">
          {t("mcpMarket.inputs.submit")}
        </button>
      </div>
    </form>
  );
}

export function RegistryCard({
  server, state, onAdd, onConnect, onOpenMcp, onFormChange, onFormSubmit, onFormCancel, onAddAnyway,
}: {
  server: MarketplaceServer;
  state: CardState;
  onAdd: () => void;
  onConnect: (name: string, anyway?: boolean) => void;
  onOpenMcp: () => void;
  onFormChange: (values: Record<string, string>) => void;
  onFormSubmit: () => void;
  onFormCancel: () => void;
  onAddAnyway?: () => void;
}) {
  const link = server.websiteUrl ?? server.repositoryUrl;
  return (
    <div className="rounded-2xl border border-hairline/50 bg-card/70 p-4" data-testid="registry-card" data-server={server.id}>
      <div className="flex items-start gap-3">
        <MarketplaceIcon src={server.iconUrl} name={server.title} className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn(FULL_NAME_CLASS, "text-[13.5px] font-semibold text-ink")} data-mcp-name>{server.title}</span>
            <span className={cn("rounded-full px-2 py-0.5 text-[10.5px] font-medium", server.official ? "bg-success/10 text-success" : "bg-raised text-ink-secondary")}>
              {t(server.official ? "mcpMarket.badge.official" : "mcpMarket.badge.community")}
            </span>
            {server.install === "remote" ? (
              <span className="flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                <Globe size={11} /> {t("mcpMarket.badge.remote")}
              </span>
            ) : server.install ? (
              <span className="flex items-center gap-1 rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">
                <HardDrive size={11} /> {t("mcpMarket.badge.local")}
              </span>
            ) : (
              <span className="rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">{t("mcpMarket.badge.manual")}</span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-ink-secondary">
            <span className="truncate">{t("mcpMarket.by", { publisher: server.publisher })}</span>
            {link && (
              <a href={link} target="_blank" rel="noreferrer noopener" className="flex shrink-0 items-center gap-0.5 hover:text-ink">
                {t("mcpMarket.source")} <ExternalLink size={10} />
              </a>
            )}
          </div>
          {server.description && <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-snug text-ink-secondary">{server.description}</p>}
        </div>
        <div className="shrink-0">
          {state.phase === "added" ? null : server.install ? (
            <AddButton name={server.title} busy={state.phase === "adding"} onClick={onAdd} />
          ) : null}
        </div>
      </div>
      {!server.install && <p className="ml-[52px] mt-2 text-[11.5px] text-ink-secondary">{t("mcpMarket.manualHint")}</p>}
      {state.phase === "added" && <div className="ml-[52px] mt-2.5"><AddedRow name={server.title} server={state.name} link={state.link} onConnect={(anyway) => onConnect(state.name, anyway)} onOpenMcp={onOpenMcp} /></div>}
      {state.phase === "error" && <div className="ml-[52px]"><CardError state={state} onAddAnyway={onAddAnyway} /></div>}
      {state.phase === "added" && state.threatScan && <div className="ml-[52px]"><ThreatScanVerdict result={state.threatScan} compact /></div>}
      {state.phase === "form" && (
        <div className="ml-[52px]">
          <InputsForm title={server.title} state={state} onChange={onFormChange} onSubmit={onFormSubmit} onCancel={onFormCancel} />
        </div>
      )}
    </div>
  );
}

type RegistryResults =
  | { phase: "loading"; servers: MarketplaceServer[] }
  | { phase: "ready"; servers: MarketplaceServer[]; nextCursor?: string; loadingMore?: boolean }
  | { phase: "offline" }
  | { phase: "error"; error: string };

export function RegistrySection({
  query, request = api, configured, onAdded, onOpenMcp,
}: {
  query: string;
  request?: Api;
  configured: ConfiguredMcpServer[];
  onAdded: (name: string) => void;
  onOpenMcp: () => void;
}) {
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [results, setResults] = useState<RegistryResults>({ phase: "loading", servers: [] });
  const generation = useRef(0);
  const lastAdd = useRef<Record<string, { title: string; values?: Record<string, string>; inputs?: MarketplaceInput[] }>>({});

  const setCard = useCallback((key: string, state: CardState) => setCards((current) => ({ ...current, [key]: state })), []);

  const runSearch = useCallback((search: string) => {
    const id = ++generation.current;
    setResults({ phase: "loading", servers: [] });
    request<{ servers: MarketplaceServer[]; nextCursor?: string }>(registryQueryPath(search))
      .then((page) => id === generation.current && setResults({ phase: "ready", servers: page.servers, nextCursor: page.nextCursor }))
      .catch((error) => {
        if (id !== generation.current) return;
        if (error instanceof ApiError && error.status === 503) setResults({ phase: "offline" });
        else setResults({ phase: "error", error: error instanceof Error ? error.message : String(error) });
      });
  }, [request]);

  useEffect(() => {
    const timer = setTimeout(() => runSearch(query), 300);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const loadMore = () => {
    if (results.phase !== "ready" || !results.nextCursor) return;
    const id = generation.current;
    setResults({ ...results, loadingMore: true });
    request<{ servers: MarketplaceServer[]; nextCursor?: string }>(registryQueryPath(query, results.nextCursor))
      .then((page) => {
        if (id !== generation.current) return;
        const seen = new Set(results.servers.map((server) => server.id));
        setResults({ phase: "ready", servers: [...results.servers, ...page.servers.filter((server) => !seen.has(server.id))], nextCursor: page.nextCursor });
      })
      .catch(() => id === generation.current && setResults({ ...results, loadingMore: false }));
  };

  const connect = async (key: string, name: string, anyway = false, threatScan?: ThreatScanResult) => {
    const card = { phase: "added" as const, name, ...(threatScan ? { threatScan } : {}) };
    setCard(key, { ...card, link: { state: "connecting" } });
    setCard(key, { ...card, link: await connectMarketplaceServer(name, request, anyway) });
  };

  const add = async (key: string, title: string, values?: Record<string, string>, inputs?: MarketplaceInput[], overrideThreatScan = false) => {
    // Ask first when the server declares inputs; nothing is sent until then.
    if (!values && inputs?.length) {
      setCard(key, { phase: "form", inputs, values: startingValues(inputs) });
      return;
    }
    lastAdd.current[key] = { title, values, inputs };
    setCard(key, { phase: "adding" });
    const outcome = await addMarketplaceServer(key, request, overrideThreatScan, values ?? {});
    if (outcome.kind === "added") {
      onAdded(outcome.name);
      await connect(key, outcome.name, overrideThreatScan, outcome.threatScan);
    } else if (outcome.kind === "blocked") {
      setCard(key, { phase: "error", error: outcome.error, threatScan: outcome.threatScan });
    } else if (values && inputs?.length) {
      // Keep what was typed so a missing or wrong value can be fixed in place.
      setCard(key, { phase: "form", inputs, values, error: outcome.error });
    } else {
      setCard(key, { phase: "error", error: outcome.error || title });
    }
  };

  const addAnyway = (key: string) => {
    const last = lastAdd.current[key];
    if (last) void add(key, last.title, last.values, last.inputs, true);
  };

  const stateFor = (server: MarketplaceServer): CardState => {
    const key = addId(server);
    const state = cards[key];
    if (state && state.phase !== "idle") return state;
    const existing = alreadyAdded(configured, {
      urls: server.remotes.map((remote) => remote.url),
      packages: server.packages.map((item) => item.identifier),
    });
    return existing ? addedState(existing) : { phase: "idle" };
  };

  return (
    <section aria-labelledby="mcp-registry-title" className="mt-9" data-testid="marketplace-registry">
      <h3 id="mcp-registry-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.search.title")}</h3>
      <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.search.subtitle")}</p>
      <div className="mt-4" aria-live="polite">
        {results.phase === "loading" && (
          <div className="flex items-center gap-2 py-8 text-[13px] text-ink-secondary">
            <Loader2 size={14} className="animate-spin" /> {t("mcpMarket.searching")}
          </div>
        )}
        {(results.phase === "offline" || results.phase === "error") && (
          <div className="flex flex-col items-center rounded-2xl border border-hairline/50 bg-raised/35 px-4 py-8 text-center">
            <WifiOff size={20} className="text-ink-secondary" />
            <div className="mt-2 text-[14px] font-medium text-ink">{t("mcpMarket.offline.title")}</div>
            <div className="mt-1 max-w-[420px] text-[12.5px] text-ink-secondary">
              {results.phase === "error" ? results.error : t("mcpMarket.offline.desc")}
            </div>
            <button
              type="button"
              onClick={() => runSearch(query)}
              className="mt-4 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink hover:bg-raised-hover"
            >
              {t("mcpMarket.retry")}
            </button>
          </div>
        )}
        {results.phase === "ready" && results.servers.length === 0 && (
          <div className="py-8 text-center">
            <div className="text-[14px] font-medium text-ink">{t("mcpMarket.noResults", { query: query.trim() })}</div>
            <div className="mt-1 text-[12.5px] text-ink-secondary">{t("mcpMarket.noResultsHint")}</div>
          </div>
        )}
        {results.phase === "ready" && results.servers.length > 0 && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {results.servers.map((server) => {
              const key = addId(server);
              const state = stateFor(server);
              return (
                <RegistryCard
                  key={server.id}
                  server={server}
                  state={state}
                  onAdd={() => void add(key, server.title, undefined, server.inputs)}
                  onConnect={(name, anyway) => void connect(key, name, anyway)}
                  onOpenMcp={onOpenMcp}
                  onFormChange={(values) => state.phase === "form" && setCard(key, { ...state, values })}
                  onFormSubmit={() => state.phase === "form" && void add(key, server.title, state.values, state.inputs)}
                  onFormCancel={() => setCard(key, { phase: "idle" })}
                  onAddAnyway={() => addAnyway(key)}
                />
              );
            })}
          </div>
        )}
        {results.phase === "ready" && results.nextCursor && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              disabled={results.loadingMore}
              onClick={loadMore}
              className="flex items-center gap-1.5 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink hover:bg-raised-hover disabled:opacity-50"
            >
              {results.loadingMore && <Loader2 size={13} className="animate-spin" />}
              {t("mcpMarket.loadMore")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
