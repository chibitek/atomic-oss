// Subscription bots' rules (docs/chibitek/subscription-bots.md;
// shared/subscription-bots.ts). Pure, so each rule is unit tested without a
// server; server/index.ts wires them into the engine-selection points, the
// sign-in refresh and the routes.
//
//   1. One bot per signed-in subscription account, made once. The record of
//      what was made (config.json `subscriptionBots.made`) is keyed by the
//      account and its owner, so signing in again never makes a second, and
//      a bot the person deleted is not made again.
//   2. It runs only on its provider's own engine, on accounts of that
//      provider on its own side of the personal line: never the Atomic
//      Engine, the company connection, a pay-per-use key or another
//      provider. Every ladder walk, failover, stand-in, rebalance and manual
//      pick reads the same refusal (`providerAllows`).
//   3. Its model is the best its account offers for the bot's job, within
//      the provider; a person may pick any other model the account offers.
//   4. When none of its accounts can take a turn, it stops with one line and
//      offers Chibi. It never fails over to another provider.
//   5. An account marked Personal makes a bot under the Private Bot's rules
//      (server/personal-bot.ts): `personal: true` on the bot.
import type { Billing } from "../shared/provider-accounts.ts";
import { ATOMIC_ENGINE_INSTANCE } from "./harness-import/engine-policy.ts";
import { MODEL_CLASSES, type ModelClass } from "../shared/engine-tiers.ts";
import type { EngineOwner } from "../shared/personal-bot.ts";
import {
  SUBSCRIPTION_PROVIDERS,
  isProviderModel,
  isSubscriptionBot,
  subscriptionBotName,
  subscriptionProvider,
  subscriptionProviderForEngine,
  type BotSubscription,
  type SubscriptionAccountState,
  type SubscriptionProvider,
} from "../shared/subscription-bots.ts";

/** The parts of an engine (EngineCandidate) these rules read. */
export interface SubscriptionCandidate {
  instanceId: string;
  driverKind: string;
  displayName: string;
  snapshot: { state: string; authenticated?: boolean; account?: { email?: string; organization?: string; method?: string } };
  models: { default: string; options: ReadonlyArray<{ id: string; custom?: boolean; provider?: string }> };
  /** How the provider account is paid for, when it was added as one. */
  billing?: Billing;
}

export interface AccountFacts {
  owner: (instanceId: string) => EngineOwner;
  /** The company connection (the Chibitek gateway): never a subscription. */
  companyManaged: (instanceId: string) => boolean;
}

/** The provider a signed-in engine is a subscription of, or undefined when
 * it is not one that gets a bot: an API key, the company connection, or an
 * engine that is not a provider's own harness. */
export function subscriptionAccount(candidate: SubscriptionCandidate, facts: AccountFacts): SubscriptionProvider | undefined {
  const provider = subscriptionProviderForEngine(candidate);
  if (!provider || candidate.instanceId === ATOMIC_ENGINE_INSTANCE) return undefined;
  // A harness that is the provider's only on some accounts (Hermes on Nous
  // Portal) needs at least one of the provider's own models to make a bot.
  if (provider.host && providerModels(provider, candidate).length === 0) return undefined;
  if (facts.companyManaged(candidate.instanceId)) return undefined;
  // a pay-per-use key or a free tier is never a plan that gets its own bot
  if (candidate.billing === "payPerUse" || candidate.billing === "free") return undefined;
  if (provider.planOnly && candidate.billing !== "subscription") return undefined;
  if (candidate.snapshot.account?.method === "api-key") return undefined;
  return provider;
}

export function signedIn(candidate: SubscriptionCandidate): boolean {
  return candidate.snapshot.state === "available" && candidate.snapshot.authenticated === true;
}

// ── config.json `subscriptionBots` ───────────────────────────────────────

export interface SubscriptionBotsConfig {
  /** Each account a bot was made for (`instanceId:owner`) and that bot's id.
   * Kept after the bot is deleted, so it is not made again. */
  made: Record<string, string>;
}

const KEY = /^[\w.@:+-]{1,240}$/;
const ID = /^[\w-]{1,120}$/;

export function subscriptionBotsConfig(raw: unknown): SubscriptionBotsConfig {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const made = value.made && typeof value.made === "object" && !Array.isArray(value.made) ? value.made as Record<string, unknown> : {};
  return {
    made: Object.fromEntries(Object.entries(made).filter(([key, id]) => KEY.test(key) && typeof id === "string" && ID.test(id))) as Record<string, string>,
  };
}

export const accountKey = (instanceId: string, owner: EngineOwner) => `${instanceId}:${owner}`;

// ── rule 1: which bots to make ───────────────────────────────────────────

export interface PlannedSubscriptionBot {
  key: string;
  name: string;
  subscription: BotSubscription;
}

/** The bots to make now: one for each signed-in subscription account that
 * never had one, named for the provider and the account. Personal accounts
 * only while the organisation allows personal bots. Deterministic: the same
 * inputs plan the same bots in the same order. */
export function planSubscriptionBots(input: {
  candidates: readonly SubscriptionCandidate[];
  config: SubscriptionBotsConfig;
  facts: AccountFacts;
  /** Other bots' names, so a new one never repeats one. */
  names: readonly string[];
  personalAllowed: boolean;
}): PlannedSubscriptionBot[] {
  const accounts = input.candidates.flatMap((candidate) => {
    const provider = subscriptionAccount(candidate, input.facts);
    return provider ? [{ candidate, provider, owner: input.facts.owner(candidate.instanceId) }] : [];
  });
  const names = [...input.names];
  const planned: PlannedSubscriptionBot[] = [];
  for (const { candidate, provider, owner } of accounts) {
    if (!signedIn(candidate)) continue;
    if (owner === "personal" && !input.personalAllowed) continue;
    const key = accountKey(candidate.instanceId, owner);
    if (Object.hasOwn(input.config.made, key)) continue;
    const siblings = accounts.some((other) => other.candidate.instanceId !== candidate.instanceId && other.provider.id === provider.id);
    const name = subscriptionBotName({
      provider, owner, siblings, accountLabel: candidate.displayName,
      organization: candidate.snapshot.account?.organization, email: candidate.snapshot.account?.email,
    }, names);
    names.push(name);
    planned.push({ key, name, subscription: { instanceId: candidate.instanceId, provider: provider.id, owner } });
  }
  return planned;
}

// ── rule 2: which engines it may run on ──────────────────────────────────

/** Whether a bot may run on an engine (and model): any engine for a bot
 * that is not a subscription bot; for one that is, only its provider's own
 * harness on a subscription account of the same owner, never the company
 * connection, and only that provider's own models. */
export function providerAllows(bot: { subscription?: unknown }, candidate: SubscriptionCandidate, facts: AccountFacts, model?: string): boolean {
  if (!isSubscriptionBot(bot)) return true;
  const pin = bot.subscription as BotSubscription;
  const provider = subscriptionProvider(pin.provider)!;
  if (subscriptionAccount(candidate, facts)?.id !== provider.id) return false;
  if (facts.owner(candidate.instanceId) !== pin.owner) return false;
  return model === undefined || isProviderModel(provider, model);
}

/** The accounts a subscription bot's turn may use, its own first, then the
 * other accounts of the same provider and owner in the order given. */
export function providerAccounts<T extends SubscriptionCandidate>(bot: { subscription?: unknown }, candidates: readonly T[], facts: AccountFacts): T[] {
  if (!isSubscriptionBot(bot)) return [];
  const own = (bot.subscription as BotSubscription).instanceId;
  const allowed = candidates.filter((candidate) => providerAllows(bot, candidate, facts));
  return [...allowed.filter((candidate) => candidate.instanceId === own), ...allowed.filter((candidate) => candidate.instanceId !== own)];
}

// ── rule 3: its model ────────────────────────────────────────────────────

/** The provider's own models this account offers. */
export function providerModels(provider: SubscriptionProvider, candidate: SubscriptionCandidate): string[] {
  const ids = [...new Set([candidate.models.default, ...candidate.models.options.map((option) => option.id)].filter(Boolean))];
  return ids.filter((id) => isProviderModel(provider, id));
}

/** The model a bot on a harness that reaches several companies (Hermes)
 * starts on: the account's first model from the provider's host. Hermes
 * lists its own config.yaml default there first when that default is on the
 * host (`nous:moonshotai/kimi-k3`), else the host's catalog default.
 * Undefined for a provider that is its own harness. */
export function hostDefaultModel(provider: SubscriptionProvider, candidate: SubscriptionCandidate): string | undefined {
  return provider.host ? providerModels(provider, candidate)[0] : undefined;
}

/** The best model this account offers for a job that asks for `wanted`:
 * the first in `ranked` (the graded models, best value first within each
 * class) of that class, else the class below, and so on, else the class
 * above; with nothing graded, the account's own default when it is the
 * provider's, else its first. Undefined when it offers none it can use. */
export function bestProviderModel(input: {
  provider: SubscriptionProvider;
  candidate: SubscriptionCandidate;
  wanted: ModelClass;
  classOf: (model: string) => ModelClass | undefined;
  /** Model ids in ladder order (cheapest per task first within a class). */
  ranked?: readonly string[];
  /** False for a model that cannot take a turn now (resting): the next one
   * in its class stands in, so one rested model never empties a class. */
  usable?: (model: string) => boolean;
}): string | undefined {
  const usable = input.usable ?? (() => true);
  const models = providerModels(input.provider, input.candidate).filter(usable);
  if (!models.length) return undefined;
  const order = new Map((input.ranked ?? []).map((id, index) => [id.toLowerCase(), index]));
  const rank = (id: string) => order.get(id.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  const at = MODEL_CLASSES.indexOf(input.wanted);
  const classes = [...MODEL_CLASSES.slice(at), ...MODEL_CLASSES.slice(0, at).reverse()];
  for (const modelClass of classes) {
    const inClass = models.filter((id) => input.classOf(id) === modelClass);
    if (inClass.length) return inClass.toSorted((a, b) => rank(a) - rank(b))[0];
  }
  const fallback = input.candidate.models.default;
  return fallback && models.includes(fallback) ? fallback : models[0];
}

// ── the bot's account, as the sidebar shows it ───────────────────────────

export function subscriptionAccountState(
  subscription: BotSubscription,
  candidates: readonly SubscriptionCandidate[] | undefined,
  facts: AccountFacts,
): SubscriptionAccountState {
  if (!candidates) return "ready";
  const candidate = candidates.find((entry) => entry.instanceId === subscription.instanceId);
  if (!candidate) return "removed";
  if (facts.owner(candidate.instanceId) !== subscription.owner) return "moved";
  return signedIn(candidate) ? "ready" : "signed-out";
}

/** Providers with a bot, for the docs and Settings copy. */
export const SUBSCRIPTION_PROVIDER_NAMES = SUBSCRIPTION_PROVIDERS.map((provider) => provider.name);

/** An automatic company fallback changes this turn's provider, never its owner or stored subscription. */
export function subscriptionFallbackProfile<T extends { personal?: boolean; subscription?: BotSubscription }>(bot: T, automatic: boolean): T {
  return automatic && !bot.personal && isSubscriptionBot(bot) ? { ...bot, subscription: undefined } : bot;
}
