// Subscription bots (docs/chibitek/subscription-bots.md). When a person signs
// in to an AI subscription, Atomic makes one bot for that account: "Claude",
// "Claude (Personal)", "ChatGPT", "Gemini (Chibitek)". The bot runs only on
// that provider's own engine and that account (never the Atomic Engine,
// never another provider), and its models are only the ones that account
// offers. These are the shapes, names and sentences the server and every
// client share; the server enforces the rules (server/subscription-bots.ts).
import { CHIEF_OF_STAFF_NAME } from "./chief-of-staff.ts";
import type { EngineOwner } from "./personal-bot.ts";
import { modelHost } from "./engine-choices.ts";

/** A provider whose subscription gets a bot of its own. */
export interface SubscriptionProvider {
  id: SubscriptionProviderId;
  /** The brand the bot is named after. English only, like every brand name. */
  name: string;
  /** The engines (driver kinds) that run this provider's own harness on a
   * signed-in account. */
  drivers: readonly string[];
  /** Words a person or a driver uses for the account that are not a label
   * of their own ("Claude subscription", "Codex"). Lowercase. */
  generic: readonly string[];
  /** On an engine that also serves other companies' models (Antigravity
   * offers Claude and GPT beside Gemini), only the models this matches are
   * the provider's own. Absent: every model the account offers is. */
  ownModels?: RegExp;
  /** On a harness that reaches several companies (Hermes), the engine is
   * this provider's only while it lists models from this host (`nous`: a
   * Hermes signed in to Nous Portal). Absent: the driver alone decides. */
  host?: string;
  /** The engine is this provider's only when it was added as a flat-plan
   * account (the MiniMax M Plan key): the same engine on a pay-per-use key
   * is not a subscription. */
  planOnly?: true;
  /** Where the person signs in again when the account is signed out. */
  signInUrl: string;
}

export type SubscriptionProviderId = "claude" | "chatgpt" | "gemini" | "grok" | "kimi" | "qwen" | "cursor" | "meta" | "nous" | "mistral" | "minimax" | "zai";

/** Which subscriptions get a bot. Deliberately not here:
 * - API keys (Anthropic API, OpenAI API, xAI API, Mistral): pay per use, not
 *   a subscription a person signs in to.
 * - The MiniMax engine on a pay-per-use key: only an M Plan account
 *   (a plan key, all MiniMax models) gets the MiniMax bot.
 * - Multi-vendor plans (Ollama Cloud, OpenCode Go, the Qwen Coding Plan key)
 *   and harnesses without a model of their own (Droid, pi, and Hermes on
 *   OpenRouter or another key): there is no single company whose models the
 *   bot could be limited to. Hermes signed in to Nous Portal is the
 *   exception (and a Hermes on the Z.ai GLM Coding Plan, below): Nous Portal is a subscription the person signs in to, so that
 *   account gets a Nous Research bot limited to the models Nous Portal
 *   serves (every `nous:` id, whoever made the model; Erick, 2026-10-23).
 * - Local models (Ollama, LM Studio, Apple Intelligence): no account to sign
 *   in to, and every bot can already use them when the person allows it.
 * - The Atomic Engine and the company connection (the Chibitek gateway):
 *   they are Atomic's own routing, which these bots never use. */
export const SUBSCRIPTION_PROVIDERS: readonly SubscriptionProvider[] = Object.freeze([
  // Claude Code also lists models it can be pointed at (a leftover API slug,
  // a settings.json custom model): only Anthropic's own count.
  {
    id: "claude", name: "Claude", drivers: ["claudeAgent"], generic: ["claude", "claude code", "claude subscription", "anthropic"],
    ownModels: /^claude-/i, signInUrl: "https://claude.ai/login",
  },
  { id: "chatgpt", name: "ChatGPT", drivers: ["codex"], generic: ["chatgpt", "codex", "chatgpt (codex)", "openai"], signInUrl: "https://chatgpt.com/auth/login" },
  {
    id: "gemini", name: "Gemini", drivers: ["antigravityAgent", "geminiAgent"], generic: ["gemini", "antigravity", "google", "google gemini"],
    ownModels: /gemini|gemma/i, signInUrl: "https://gemini.google.com/",
  },
  { id: "grok", name: "Grok", drivers: ["grokAgent"], generic: ["grok", "grok subscription", "xai", "supergrok"], signInUrl: "https://grok.com/" },
  { id: "kimi", name: "Kimi", drivers: ["kimiAgent"], generic: ["kimi", "kimi code", "moonshot"], signInUrl: "https://www.kimi.com/" },
  { id: "qwen", name: "Qwen", drivers: ["qwenAgent"], generic: ["qwen", "qwen code"], signInUrl: "https://chat.qwen.ai/" },
  { id: "cursor", name: "Cursor", drivers: ["cursorAgent"], generic: ["cursor", "cursor agent"], signInUrl: "https://cursor.com/dashboard" },
  // Meta's Muse Code plan, used only through the Muse Code CLI (Meta allows
  // the plan's credential for Muse Code alone).
  {
    id: "meta", name: "Muse Code", drivers: ["museCode"], generic: ["muse", "muse code", "meta", "meta muse", "meta muse code"],
    signInUrl: "https://dev.meta.ai/",
  },
  {
    id: "nous", name: "Nous Research", drivers: ["hermesAgent"], generic: ["nous", "nous research", "nous portal", "hermes", "hermes agent"],
    host: "nous", ownModels: /^nous:./i, signInUrl: "https://portal.nousresearch.com/",
  },
  // Vibe Pro and Team plans, signed in through Mistral Vibe's own browser
  // sign-in; Vibe runs only Mistral's models.
  {
    id: "mistral", name: "Mistral", drivers: ["vibeAgent"], generic: ["mistral", "mistral vibe", "vibe", "le chat", "mistral le chat"],
    signInUrl: "https://chat.mistral.ai/code",
  },
  // The M Plan's key (sk-cp-) on the MiniMax engine; MiniMax allows it in any tool.
  {
    id: "minimax", name: "MiniMax", drivers: ["minimax"], generic: ["minimax", "minimax (api)", "minimax m plan", "m plan", "minimax coding plan"],
    planOnly: true, signInUrl: "https://platform.minimax.io/console/plan",
  },
  // A Hermes the person set up themselves with a Z.ai key on the GLM Coding
  // Plan endpoint (server/drivers/acp/hermes.ts hermesZaiCodingPlan). Atomic
  // setup never installs Hermes: the Z.ai card takes the plan key directly.
  // A Hermes on Nous Portal and the plan together makes the Nous Research bot only.
  {
    id: "zai", name: "Z.ai GLM", drivers: ["hermesAgent"], generic: ["z.ai", "zai", "z.ai glm", "glm", "glm coding plan", "hermes", "hermes agent"],
    host: "zai-coding-plan", ownModels: /^zai:./i, signInUrl: "https://z.ai/manage-apikey/apikey-list",
  },
]);

export function subscriptionProvider(id: unknown): SubscriptionProvider | undefined {
  return SUBSCRIPTION_PROVIDERS.find((provider) => provider.id === id);
}

/** The provider whose own harness this driver always is, or undefined (a
 * harness that is a provider's only on some accounts, like Hermes, needs
 * `subscriptionProviderForEngine`). */
export function subscriptionProviderForDriver(driverKind: string | undefined): SubscriptionProvider | undefined {
  return driverKind ? SUBSCRIPTION_PROVIDERS.find((provider) => !provider.host && provider.drivers.includes(driverKind)) : undefined;
}

/** The provider whose subscription this engine is signed in to, or
 * undefined: the driver's own provider, or (Hermes) the host its models
 * come from when that host makes models of its own. */
export function subscriptionProviderForEngine(engine: { driverKind: string; models: { options: ReadonlyArray<{ id: string; provider?: string }> } }): SubscriptionProvider | undefined {
  const fixed = subscriptionProviderForDriver(engine.driverKind);
  if (fixed) return fixed;
  return SUBSCRIPTION_PROVIDERS.find((provider) => provider.host && provider.drivers.includes(engine.driverKind)
    && engine.models.options.some((option) => modelHost(engine.driverKind, option) === provider.host));
}

/** Whether a model on this engine is the provider's own. A `host::model` id
 * is another host's model run through the harness (a local inject: Ollama,
 * Ollama Cloud, LM Studio), so it is never the provider's, whoever made the
 * model: a Claude bot runs Anthropic's Claude, not Claude from another host
 * (Erick, 2026-11-13). Otherwise always, except on an engine that also
 * serves other companies' models (`ownModels`). */
export function isProviderModel(provider: SubscriptionProvider, model: string): boolean {
  if (model.includes("::")) return false;
  return provider.ownModels ? provider.ownModels.test(model) : true;
}

/** What a subscription bot carries (BotRecord.subscription): the one account
 * it runs on, its provider, and which side of the personal line that
 * account was on when the bot was made. Set only by Atomic; no request can. */
export interface BotSubscription {
  /** The engine instance: one instance is one signed-in account. */
  instanceId: string;
  provider: SubscriptionProviderId;
  owner: EngineOwner;
}

export function isSubscriptionBot(bot: { subscription?: unknown } | null | undefined): boolean {
  const value = bot?.subscription as Partial<BotSubscription> | undefined;
  return Boolean(value && typeof value.instanceId === "string" && subscriptionProvider(value.provider));
}

/** The managed-preferences key (docs/chibitek/mdm/README.md):
 * `auto` (the default) makes a bot for each AI subscription signed in to;
 * `off` makes none. Bots already made are left as they are. */
export const SUBSCRIPTION_BOTS_MDM_KEY = "SubscriptionBots";
export type SubscriptionBotsPolicy = "auto" | "off";

/** How a subscription bot's account is doing, for the sidebar and its
 * conversation: ready; resting (every account of its provider is out of
 * usage for now); signed out (with a reconnect button); moved to the other
 * side of the personal line (a new bot was made for it there); or removed
 * from Settings > AI & accounts. */
export type SubscriptionAccountState = "ready" | "resting" | "signed-out" | "moved" | "removed";

export interface SubscriptionBotRow {
  botId: string;
  instanceId: string;
  provider: SubscriptionProviderId;
  owner: EngineOwner;
  state: SubscriptionAccountState;
  /** Resting: when the soonest of its accounts is back (epoch ms). */
  until?: number;
  /** The account's name as Settings > AI & accounts shows it. */
  accountLabel: string;
}

/** GET /api/subscription-bots. */
export interface SubscriptionBotsView {
  /** Atomic makes a bot for each subscription signed in to. */
  auto: boolean;
  /** An MDM profile set the key (shown as "Managed by your organization"). */
  managed: boolean;
  bots: SubscriptionBotRow[];
}

export const SUBSCRIPTION_BOT_REFUSALS = {
  otherProvider: (bot: string, provider: string) => `${bot} runs only on your ${provider} account. To use another AI, ask Chibi or another bot.`,
  notCreatedHere: "Subscription bots are made by Atomic when you sign in to an AI account.",
} as const;

// ── naming ───────────────────────────────────────────────────────────────

/** What a subscription bot is named after. */
export interface SubscriptionNameInput {
  provider: SubscriptionProvider;
  /** The account's display name in Settings > AI & accounts. */
  accountLabel?: string;
  owner: EngineOwner;
  /** The organisation the provider reports for the account (Claude's team
   * plans), when it is a real organisation name. */
  organization?: string;
  /** The account's email, when the CLI reports one. */
  email?: string;
  /** Another account of the same provider is signed in here too. */
  siblings: boolean;
}

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com",
  "yahoo.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "hey.com", "fastmail.com",
]);

const titleCase = (value: string) => value.replace(/(^|[\s-])(\p{L})/gu, (_match, lead: string, letter: string) => lead + letter.toUpperCase());

/** "Chibitek" from "erick@example.invalid"; undefined for a free mail domain. */
export function companyFromEmail(email: string | undefined): string | undefined {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  if (!domain || FREE_MAIL.has(domain)) return undefined;
  const label = domain.split(".").filter(Boolean).at(-2) ?? domain.split(".")[0];
  return label ? titleCase(label) : undefined;
}

/** A real organisation name, not a CLI's placeholder ("x@y.com's Organization"). */
function organizationName(value: string | undefined): string | undefined {
  const name = value?.trim();
  if (!name || name.length > 40 || /@|'s organi[sz]ation$/i.test(name) || /^personal$/i.test(name)) return undefined;
  return name;
}

/** The person's own words for an account, with the brand and the generic
 * words taken out: "Claude Work" is "Work", "Claude subscription" nothing. */
export function accountLabelRemainder(provider: SubscriptionProvider, label: string | undefined): string | undefined {
  const raw = label?.trim();
  if (!raw) return undefined;
  if (provider.generic.includes(raw.toLowerCase())) return undefined;
  const words = [provider.name, ...provider.generic, "subscription", "account", "plan", "login"]
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  const rest = raw.replace(new RegExp(`\\b(?:${words.join("|")})\\b`, "gi"), " ")
    .replace(/[()[\]·:,|–—-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!rest || rest.length > 40) return undefined;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** The bot's name: the provider's brand, plus the account's own label or
 * its ownership tag when one is needed to tell it apart.
 *   1. The person named the account ("Claude Work"): "Claude (Work)".
 *   2. A Personal account: "Claude (Personal)".
 *   3. A company account beside another account of the same provider: the
 *      company's name ("Claude (Chibitek)"), else "Claude (Company)".
 *   4. Otherwise the brand alone: "Claude".
 * Never Chibi. `taken` (other bots' names) is checked case-insensitively; a
 * clash takes the account's email, then a number. */
export function subscriptionBotName(input: SubscriptionNameInput, taken: readonly string[]): string {
  const brand = input.provider.name;
  const own = accountLabelRemainder(input.provider, input.accountLabel);
  const company = organizationName(input.organization) ?? companyFromEmail(input.email);
  const tag = own ?? (input.owner === "personal" ? "Personal" : input.siblings ? company ?? "Company" : undefined);
  const base = tag ? `${brand} (${tag})` : brand;
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  used.add(CHIEF_OF_STAFF_NAME.toLowerCase());
  if (!used.has(base.toLowerCase())) return base;
  const email = input.email?.trim();
  if (email && email.length <= 60) {
    const withEmail = `${brand} (${tag ? `${tag}, ` : ""}${email})`;
    if (!used.has(withEmail.toLowerCase())) return withEmail;
  }
  for (let n = 2; ; n++) {
    const numbered = `${base} ${n}`;
    if (!used.has(numbered.toLowerCase())) return numbered;
  }
}

/** The one line a subscription bot's turn stops with when no account of
 * its provider (on its side of the personal line) can take it. Never moves
 * to another provider; offers Chibi instead. */
export function subscriptionStopLine(input: { botName: string; provider: string; until?: number; signedOut?: boolean }, formatTime: (at: number) => string): string {
  if (input.signedOut) return `${input.botName} is signed out of ${input.provider}. Sign in again to keep going, or hand this to ${CHIEF_OF_STAFF_NAME}.`;
  const back = input.until !== undefined ? ` until ${formatTime(input.until)}` : " for now";
  return `${input.botName} is resting${back}. It only uses ${input.provider}, so you can wait or hand this to ${CHIEF_OF_STAFF_NAME}.`;
}

/** The stop code a client reads to offer "Hand to Chibi". */
export const SUBSCRIPTION_STOP_CODE = "subscription_resting";

// ── Claude account connectors per bot ────────────────────────────────────

/** Claude Code's tool prefix for an MCP server ("claude.ai Slack" is
 * `mcp__claude_ai_Slack`): every character but letters, digits, `_` and
 * `-` becomes `_`. A permission rule naming the prefix covers every tool of
 * that server, which is how a bot turns one connector off. */
export function claudeMcpServerRule(serverName: string): string {
  return `mcp__${serverName.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** The server name Claude Code gives a claude.ai connector. */
export function claudeAccountServerName(connectorName: string): string {
  return `claude.ai ${connectorName}`;
}

/** GET /api/bots/:id/claude-connectors: what Access settings lists. */
export interface BotClaudeConnectorsView {
  /** The bot's engine is Claude Code on a claude.ai login. Every other bot
   * shows none, with a note. */
  engine: "claude" | "other" | "api-key";
  /** The bot gets its Claude account's connectors: the app-wide switch is
   * on, or this bot has them on (every Claude subscription bot does). */
  enabled: boolean;
  /** The app-wide "Also use my Claude Code MCP servers" switch. */
  appWide: boolean;
  /** An organisation policy keeps every MCP source but Atomic's own out. */
  restricted: boolean;
  state: "ok" | "signed-out" | "error" | "loading";
  accountLabel?: string;
  connectors: Array<{ name: string; state: "connected" | "needs-auth" | "failed"; on: boolean }>;
}
