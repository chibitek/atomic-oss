// The card a bot's open_marketplace call leaves in a conversation
// (server/index.ts /api/internal/marketplace/open), and the button a
// chibi://marketplace link renders as. A match opens Settings > Marketplace
// with that service searched for (an account built into Atomic opens
// Settings > Accounts instead); no match offers to send the request to
// Chibitek as an idea through the in-app feedback form. A server the person
// already added shows what it still needs, and when that is only this bot's
// permission, their click on the card grants it (bots cannot).
import type { ReactNode } from "react";
import { Lightbulb, Store } from "lucide-react";
import { t } from "@/lib/i18n";
import { openFeedback } from "@/lib/feedback";
import { addedServiceState, useMcpServers } from "@/lib/mcp-servers";
import { usePersonalConnections } from "@/lib/personal-bot";
import { useStore, type Message } from "@/state/store";
import { featuredMcpIcon, MCP_FEATURED } from "../../shared/mcp-featured";
import { MarketplaceIcon } from "./McpMarketplace";

const ADDED_HINT = {
  loading: "chat.marketplace.addedLoading",
  gone: "chat.marketplace.addedGone",
  off: "chat.marketplace.addedOff",
  "not-allowed": "chat.marketplace.addedNotAllowed",
  ready: "chat.marketplace.addedReady",
} as const;

function AddedServiceCard({ name, server, botId }: { name: string; server: string; botId: string }) {
  const { state, dispatch } = useStore();
  const { servers } = useMcpServers();
  const personal = usePersonalConnections().connections.mcpServers;
  const bot = state.bots.find((entry) => entry.id === botId);
  const access = addedServiceState(servers, server, bot, personal);
  const params = { name, bot: bot?.name ?? "" };
  const icon = MCP_FEATURED.find((entry) => entry.name === name)?.id;
  return (
    <div className="w-[min(30rem,100%)] rounded-2xl border border-hairline/50 bg-card px-4 py-3.5" data-testid="marketplace-card" data-source="added" data-access={access}>
      <div className="flex items-start gap-3">
        <MarketplaceIcon src={icon && featuredMcpIcon(icon)} name={name} className="size-9" />
        <div className="min-w-0 flex-1">
          <div className="wrap-anywhere text-[14px] font-medium text-ink">{name}</div>
          <p role="status" className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t(ADDED_HINT[access], params)}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {access === "not-allowed" && bot && (
              <button
                type="button"
                disabled={!!bot.busy}
                className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                onClick={() => dispatch({ type: "updateBot", botId: bot.id, patch: { mcpServers: [...(bot.mcpServers ?? []), server] } })}
              >
                {t("chat.marketplace.allowBot", params)}
              </button>
            )}
            <button type="button" className="ui-button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "mcpServers" })}>
              {t("chat.marketplace.openServers")}
            </button>
          </div>
          {access === "not-allowed" && bot?.busy && <p className="mt-2 text-[11.5px] text-ink-secondary">{t("chat.marketplace.allowBusy", params)}</p>}
        </div>
      </div>
    </div>
  );
}

/** `botId`: the bot whose conversation this is, for cards without a sender. */
export function MarketplaceCard({ message, botId }: { message: Message; botId?: string }) {
  const { dispatch } = useStore();
  const card = message.marketplace;
  if (!card) return null;
  if (card.source === "added" && card.serverId) {
    return <AddedServiceCard name={card.name} server={card.serverId.slice("added:".length)} botId={message.from?.botId ?? botId ?? ""} />;
  }
  const open = () => dispatch(card.source === "account"
    ? { type: "toggleAppSettings", open: true, section: "accounts" }
    : { type: "openMarketplace", query: card.query, ...(card.serverId ? { serverId: card.serverId } : {}) });
  const featuredId = card.source === "featured" && card.serverId?.startsWith("featured:") ? card.serverId.slice("featured:".length) : undefined;

  if (card.source === "none") {
    return (
      <div className="w-[min(30rem,100%)] rounded-2xl border border-hairline/50 bg-card px-4 py-3.5" data-testid="marketplace-card" data-source="none">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-raised text-ink-secondary"><Lightbulb size={17} /></div>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium text-ink">{t("chat.marketplace.none", { name: card.name })}</div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("chat.marketplace.noneHint")}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90" onClick={() => openFeedback("idea", t("feedback.connectionIdea", { name: card.name }))}>
                {t("chat.marketplace.suggest")}
              </button>
              <button type="button" className="ui-button" onClick={open}>{t("chat.marketplace.open")}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-[min(30rem,100%)] rounded-2xl border border-hairline/50 bg-card px-4 py-3.5" data-testid="marketplace-card" data-source={card.source}>
      <div className="flex items-start gap-3">
        {featuredId ? <MarketplaceIcon src={featuredMcpIcon(featuredId)} name={card.name} className="size-9" /> : <MarketplaceIcon name={card.name} className="size-9" />}
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-ink">{card.name}</div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">
            {card.source === "account" ? t("chat.marketplace.accountHint") : card.source === "claude" ? t("chat.marketplace.claudeHint") : t("chat.marketplace.directHint")}
          </p>
          <button type="button" className="mt-3 rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90" onClick={open}>
            {card.source === "account" ? t("chat.marketplace.connectAccount", { name: card.name }) : card.source === "claude" ? t("chat.marketplace.connectClaude", { name: card.name }) : t("chat.marketplace.connect", { name: card.name })}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A chibi://marketplace link in a bot's reply, as a button. */
export function MarketplaceLinkButton({ query, serverId, children }: { query: string; serverId?: string; children?: ReactNode }) {
  const { dispatch } = useStore();
  return (
    <button
      type="button"
      onClick={() => dispatch({ type: "openMarketplace", query, ...(serverId ? { serverId } : {}) })}
      className="inline-flex items-center gap-1 rounded-md bg-accent/10 px-1.5 py-0.5 align-baseline text-[13.5px] font-medium text-accent hover:bg-accent/15"
      data-testid="marketplace-link"
    >
      <Store size={13} aria-hidden="true" />
      {children ?? t("chat.marketplace.open")}
    </button>
  );
}
