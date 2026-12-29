// The top of the Marketplace: the best match for a search a bot opened
// (open_marketplace), the services most companies connect first with the
// best path for each (shared/marketplace-recommended.ts), and the apps that
// come through the person's own Claude account (shared/claude-connectors.ts,
// read live from each signed-in Claude engine by
// GET /api/marketplace/claude-connectors).
import { useEffect, useState, type ReactNode } from "react";
import { Check, ExternalLink, Lightbulb, Loader2 } from "lucide-react";
import { api, useStore } from "@/state/store";
import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { openExternalLink } from "@/lib/app-links";
import { openFeedback } from "@/lib/feedback";
import { CLAUDE_CONNECTORS_URL, type ClaudeAccountConnector } from "../../shared/claude-connectors";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";
import { accountMatches, claudeConnectorMatches, featuredMatches, namesMatch, type BuiltInAccount } from "../../shared/marketplace-match";
import { featuredMcpIcon, type McpFeaturedServer } from "../../shared/mcp-featured";
import { RECOMMENDED_SERVICES, recommendedPath } from "../../shared/marketplace-recommended";
import { MarketplaceIcon } from "./McpMarketplace";

type Api = typeof api;

/** GET /api/marketplace/claude-connectors, one signed-in Claude engine. */
export interface ClaudeEngineConnectors {
  instanceId: string;
  displayName: string;
  owner: "company" | "personal";
  state: "ok" | "signed-out" | "api-key" | "error";
  connectors: Array<{ name: string; url: string; state: "connected" | "needs-auth" | "failed" }>;
}

export interface ClaudeConnectorsResponse {
  enabled: boolean;
  engines: ClaudeEngineConnectors[];
}

export function useClaudeAccountConnectors(request: Api = api): ClaudeConnectorsResponse | null | "error" {
  const [data, setData] = useState<ClaudeConnectorsResponse | null | "error">(null);
  useEffect(() => {
    let alive = true;
    request<ClaudeConnectorsResponse>("/api/marketplace/claude-connectors")
      .then((body) => alive && setData(body))
      .catch(() => alive && setData("error"));
    return () => {
      alive = false;
    };
  }, [request]);
  return data;
}

/** Which engines have this connector switched on and signed in. */
export function connectedVia(connector: ClaudeAccountConnector, data: ClaudeConnectorsResponse | null | "error"): ClaudeEngineConnectors[] {
  if (!data || data === "error") return [];
  return data.engines.filter((engine) => engine.connectors.some((live) => live.state === "connected"
    && namesMatch(live.name.replace(/^claude\.ai\s+/i, ""), [connector.name, ...connector.aliases])));
}

function ClaudeBadge({ connector, data }: { connector: ClaudeAccountConnector; data: ClaudeConnectorsResponse | null | "error" }) {
  const engines = connectedVia(connector, data);
  if (!engines.length) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[10.5px] font-medium text-success" data-testid="connected-via-claude">
      <Check size={11} /> {t("mcpMarket.claude.connected")}
    </span>
  );
}

function OpenClaudeButton({ label }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={() => void openExternalLink(CLAUDE_CONNECTORS_URL)}
      className="inline-flex items-center gap-1.5 rounded-full bg-raised px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-raised-hover"
    >
      <ExternalLink size={13} /> {label ?? t("mcpMarket.claude.open")}
    </button>
  );
}

function SuggestButton({ name }: { name: string }) {
  return (
    <button
      type="button"
      onClick={() => openFeedback("idea", t("feedback.connectionIdea", { name }))}
      aria-label={t("mcpMarket.suggestAria", { name })}
      className="inline-flex items-center gap-1.5 rounded-full bg-raised px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-raised-hover"
    >
      <Lightbulb size={13} /> {t("mcpMarket.suggest")}
    </button>
  );
}

function ClaudeConnectorTile({ connector, data, highlight = false }: { connector: ClaudeAccountConnector; data: ClaudeConnectorsResponse | null | "error"; highlight?: boolean }) {
  return (
    <div className={cn("flex flex-col rounded-2xl border bg-card/80 p-4", highlight ? "border-accent/60" : "border-hairline/50")} data-testid="claude-connector" data-connector={connector.id}>
      <div className="flex items-start gap-3">
        <MarketplaceIcon name={connector.name} />
        <div className="min-w-0 flex-1">
          <div className={cn(FULL_NAME_CLASS, "text-[14px] font-semibold text-ink")} data-mcp-name>{connector.name}</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <span className="inline-block rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">{t("mcpMarket.path.claude")}</span>
            <ClaudeBadge connector={connector} data={data} />
          </div>
        </div>
      </div>
      <p className="mt-2.5 flex-1 text-[12.5px] leading-snug text-ink-secondary">{connector.description}</p>
      <div className="mt-3"><OpenClaudeButton /></div>
    </div>
  );
}

/** An account built into Atomic (Apple on a Mac): nothing to add, the
 * person turns it on in Settings > Accounts. */
function BuiltInAccountTile({ account }: { account: BuiltInAccount }) {
  const { dispatch } = useStore();
  return (
    <div className="flex flex-col rounded-2xl border border-accent/40 bg-card/80 p-4" data-testid="marketplace-account-tile">
      <div className="flex items-center gap-3">
        <MarketplaceIcon name={account.name} className="size-9" />
        <div className={cn(FULL_NAME_CLASS, "flex-1 text-[14px] font-medium text-ink")} data-mcp-name>{account.name}</div>
      </div>
      <p className="mt-2 text-[12.5px] text-ink-secondary">{account.description}</p>
      <p className="mt-1 text-[12px] text-ink-secondary">{t("mcpMarket.best.account")}</p>
      <button type="button" className="ui-button mt-3 self-start" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "accounts" })}>
        {t("mcpMarket.best.openAccounts")}
      </button>
    </div>
  );
}

/** The search a bot's card opened, answered first: what matched, or that
 * nothing did, with the way to suggest it. */
export function BestMatch({
  query, data, renderFeatured,
}: {
  query: string;
  data: ClaudeConnectorsResponse | null | "error";
  renderFeatured: (server: McpFeaturedServer) => ReactNode;
}) {
  const term = query.trim();
  if (!term) return null;
  const accounts = accountMatches(term, isMacPlatform() ? "darwin" : "win32");
  const featured = featuredMatches(term);
  const claude = featured.length ? [] : claudeConnectorMatches(term);
  return (
    <section aria-labelledby="mcp-best-title" className="mb-9" data-testid="marketplace-best-match">
      <h3 id="mcp-best-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.best.title", { query: term })}</h3>
      {accounts.length || featured.length || claude.length ? (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((account) => <BuiltInAccountTile key={account.provider} account={account} />)}
          {featured.map((server) => <div key={server.id} className="contents">{renderFeatured(server)}</div>)}
          {claude.map((connector) => <ClaudeConnectorTile key={connector.id} connector={connector} data={data} highlight />)}
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-hairline/50 bg-raised/35 px-4 py-3">
          <p className="min-w-0 flex-1 text-[12.5px] text-ink-secondary">{t("mcpMarket.best.none", { query: term })}</p>
          <SuggestButton name={term} />
        </div>
      )}
    </section>
  );
}

export function RecommendedServices({
  data, renderAdd,
}: {
  data: ClaudeConnectorsResponse | null | "error";
  /** The Add control (or "added" row) for a server Atomic connects itself. */
  renderAdd: (server: McpFeaturedServer) => ReactNode;
}) {
  return (
    <section aria-labelledby="mcp-recommended-title" className="mb-9" data-testid="marketplace-recommended">
      <h3 id="mcp-recommended-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.recommended.title")}</h3>
      <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.recommended.subtitle")}</p>
      <ul className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-2">
        {RECOMMENDED_SERVICES.map((service) => {
          const path = recommendedPath(service);
          // only what is really available; a missing service is the bot's
          // "not available yet, send it as an idea" answer, not a card here
          if (path.kind === "none") return null;
          return (
            <li key={service.name} className="flex items-center gap-3 rounded-xl border border-hairline/40 bg-card/70 px-3 py-2.5" data-path={path.kind}>
              <MarketplaceIcon src={path.kind === "direct" ? featuredMcpIcon(path.server.id) : undefined} name={service.name} className="size-8" />
              <div className="min-w-0 flex-1">
                <div className={cn(FULL_NAME_CLASS, "text-[13.5px] font-medium text-ink")} data-mcp-name>{service.name}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-secondary">
                  {t(path.kind === "direct" ? "mcpMarket.path.direct" : "mcpMarket.path.claude")}
                  {path.kind === "claude" && <ClaudeBadge connector={path.connector} data={data} />}
                </div>
              </div>
              <div className="shrink-0">
                {path.kind === "direct" ? renderAdd(path.server) : <OpenClaudeButton label={t("mcpMarket.claude.turnOn")} />}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const ownerKey = (owner: "company" | "personal") => (owner === "personal" ? "mcpMarket.claude.owner.personal" : "mcpMarket.claude.owner.company");

export function ClaudeAccountApps({ data, claudeSwitch }: { data: ClaudeConnectorsResponse | null | "error"; claudeSwitch?: ReactNode }) {
  return (
    <section aria-labelledby="mcp-claude-title" className="mt-9" data-testid="marketplace-claude">
      <h3 id="mcp-claude-title" className="text-[15px] font-semibold text-ink">{t("mcpMarket.claude.title")}</h3>
      <p className="mt-1 max-w-[640px] text-[12.5px] leading-relaxed text-ink-secondary">{t("mcpMarket.claude.subtitle")}</p>
      <div className="mt-3"><OpenClaudeButton /></div>
      {claudeSwitch}
      <div className="mt-4" aria-live="polite">
        {data === null ? (
          <div className="flex items-center gap-2 text-[12.5px] text-ink-secondary"><Loader2 size={13} className="animate-spin" /> {t("mcpMarket.claude.loading")}</div>
        ) : data === "error" ? null : data.engines.length === 0 ? (
          <p className="text-[12.5px] text-ink-secondary">{t("mcpMarket.claude.noEngine")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {data.engines.map((engine) => {
              const label = t("mcpMarket.claude.engine", { engine: engine.displayName, owner: t(ownerKey(engine.owner)) });
              const connected = engine.connectors.filter((connector) => connector.state === "connected");
              return (
                <div key={engine.instanceId} className="rounded-xl border border-hairline/40 bg-card/70 px-3 py-2.5" data-testid="claude-engine">
                  <div className="text-[13px] font-medium text-ink">{label}</div>
                  <p className="mt-1 text-[12px] text-ink-secondary">
                    {engine.state === "api-key" ? t("mcpMarket.claude.apiKey", { engine: engine.displayName })
                      : engine.state === "signed-out" ? t("mcpMarket.claude.signedOut", { engine: engine.displayName })
                        : engine.state === "error" ? t("mcpMarket.claude.error", { engine: engine.displayName })
                          : connected.length === 0 ? t("mcpMarket.claude.none")
                            : connected.map((connector) => connector.name.replace(/^claude\.ai\s+/i, "")).join(", ")}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
