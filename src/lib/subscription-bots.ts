// Subscription bots on the desktop (shared/subscription-bots.ts): the state
// of each one's account, and each Claude bot's "Connected via Claude" list.
import { useCallback, useEffect, useState } from "react";

import { api } from "@/state/store";
import {
  isProviderModel, subscriptionProvider,
  type BotClaudeConnectorsView, type BotSubscription, type SubscriptionBotRow, type SubscriptionBotsView, type SubscriptionProviderId,
} from "../../shared/subscription-bots";

export const SUBSCRIPTION_BOTS_EVENT = "atomic:subscription-bots";
const POLL_MS = 60_000;

/** The server's view, or null while loading or where it is not offered (an
 * older server). Read again every minute and whenever a bot changes, so a
 * rest that ends or a sign-in that lapses shows without a restart. */
export function useSubscriptionBots(): { view: SubscriptionBotsView | null; reload: () => Promise<void> } {
  const [view, setView] = useState<SubscriptionBotsView | null>(null);
  const reload = useCallback(async () => {
    try {
      setView(await api<SubscriptionBotsView>("/api/subscription-bots"));
    } catch {
      setView(null);
    }
  }, []);
  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(SUBSCRIPTION_BOTS_EVENT, onChange);
    const timer = window.setInterval(onChange, POLL_MS);
    return () => {
      window.removeEventListener(SUBSCRIPTION_BOTS_EVENT, onChange);
      window.clearInterval(timer);
    };
  }, [reload]);
  return { view, reload };
}

export function subscriptionRow(view: SubscriptionBotsView | null, botId: string): SubscriptionBotRow | undefined {
  return view?.bots.find((row) => row.botId === botId);
}

/** The provider icon a subscription bot wears until the person picks another. */
export const SUBSCRIPTION_ICON_DRIVER: Readonly<Record<SubscriptionProviderId, string>> = {
  claude: "claudeAgent",
  chatgpt: "codex",
  gemini: "antigravityAgent",
  grok: "grokAgent",
  kimi: "kimiAgent",
  qwen: "qwenAgent",
  cursor: "cursorAgent",
  meta: "museCode",
  nous: "hermesAgent",
  mistral: "vibeAgent",
  minimax: "minimax",
  zai: "hermesAgent",
};

/** One bot's "Connected via Claude" list; null while loading. */
export function useBotClaudeConnectors(botId: string, modelInstanceId: string): {
  view: BotClaudeConnectorsView | null;
  error: string | null;
  refresh: () => Promise<void>;
  save: (patch: { enabled?: boolean; off?: string[] }) => Promise<void>;
} {
  const [view, setView] = useState<BotClaudeConnectorsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (fresh: boolean) => {
    try {
      setView(await api<BotClaudeConnectorsView>(`/api/bots/${encodeURIComponent(botId)}/claude-connectors${fresh ? "?fresh=1" : ""}`));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [botId]);
  // The engine decides whether there is a list at all: read it again on a switch.
  useEffect(() => {
    setView(null);
    void load(false);
  }, [load, modelInstanceId]);
  const save = useCallback(async (patch: { enabled?: boolean; off?: string[] }) => {
    try {
      setView(await api<BotClaudeConnectorsView>(`/api/bots/${encodeURIComponent(botId)}/claude-connectors`, {
        method: "PUT", body: JSON.stringify(patch),
      }));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [botId]);
  return { view, error, refresh: () => load(true), save };
}

/** The connectors to keep off after one is switched. */
export function toggledOff(view: BotClaudeConnectorsView, name: string): string[] {
  const off = view.connectors.filter((connector) => !connector.on).map((connector) => connector.name);
  return off.includes(name) ? off.filter((entry) => entry !== name) : [...off, name];
}

/** The engines a bot's model picker offers: every one, except for a
 * subscription bot, which is offered its own account only, with only its
 * provider's own models (Gemini's bot on Antigravity sees Gemini models). */
export function subscriptionPickerInstances<T extends { instanceId: string; models: { default: string; options: Array<{ id: string }> } }>(
  bot: { subscription?: BotSubscription },
  instances: T[],
): T[] {
  const pin = bot.subscription;
  if (!pin) return instances;
  const provider = subscriptionProvider(pin.provider);
  return instances.filter((instance) => instance.instanceId === pin.instanceId).map((instance) => {
    if (!provider) return instance;
    const options = instance.models.options.filter((option) => isProviderModel(provider, option.id));
    // Hermes' default is its config sentinel, not a Nous id: point at the
    // first model the bot may use instead.
    const fallback = options.some((option) => option.id === instance.models.default) ? instance.models.default : options[0]?.id ?? instance.models.default;
    return { ...instance, models: { ...instance.models, default: fallback, options } };
  });
}
