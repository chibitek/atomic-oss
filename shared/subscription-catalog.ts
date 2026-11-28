// Settings > AI & accounts > Subscriptions: every AI subscription a person
// might pay for, in the order the tab shows them, and how Atomic signs in to
// each one. A provider with no real way in says so plainly (`unavailable`);
// it never asks for a developer key here (those live on the API keys tab).
//
// Checked against what Atomic's engines support and what each company offers
// on 2026-10-15 (sources in the pull request that added this file); Meta Muse
// Code on 2026-10-23 (dev.meta.ai/docs/muse-code).

/** How a person signs in to a subscription:
 * - `account`: an ACCOUNT_PROVIDERS entry (shared/provider-accounts.ts).
 *   Every account is its own engine, tagged Company or Personal, and can be
 *   added more than once.
 * - `engine`: the engine's own sign-in, one account per computer for now
 *   (its CLI keeps a single login outside any folder Atomic can separate).
 * - `unavailable`: no sign-in Atomic can use. `blocker` says whose side it
 *   is on: the company offers no sign-in for other apps (`provider`), or the
 *   company does and Atomic cannot use it yet (`atomic`). */
export type SubscriptionSignIn =
  | { kind: "account"; provider: string }
  | { kind: "engine"; driver: string }
  | { kind: "unavailable"; blocker: "provider" | "atomic" };

/** The provider's logo: a subscription-bot logo (ProviderLogos.tsx), an
 * engine's mark, a preset provider icon, or a letter when Atomic has no
 * licensed mark. */
export type SubscriptionLogo =
  | { kind: "bot"; id: "claude" | "chatgpt" | "gemini" | "grok" | "kimi" | "qwen" | "cursor" | "nous" | "mistral" }
  | { kind: "driver"; driver: string }
  | { kind: "preset"; preset: "meta" | "mistral" | "perplexity" }
  | { kind: "letter"; letter: string };

export interface SubscriptionCatalogEntry {
  id: string;
  /** Brand names stay in English in every language. */
  name: string;
  logo: SubscriptionLogo;
  signIn: SubscriptionSignIn;
  /** Where the person buys or manages the plan. */
  plansUrl?: string;
  /** The same company's sign-in for email, calendar and files, which is a
   * different thing (Settings > AI & accounts > Google & Microsoft). */
  dataAccess?: "google" | "microsoft";
}

export const SUBSCRIPTION_CATALOG: readonly SubscriptionCatalogEntry[] = Object.freeze([
  { id: "claude", name: "Claude", logo: { kind: "bot", id: "claude" }, signIn: { kind: "account", provider: "claude" }, plansUrl: "https://claude.ai/upgrade" },
  { id: "chatgpt", name: "ChatGPT", logo: { kind: "bot", id: "chatgpt" }, signIn: { kind: "account", provider: "codex" }, plansUrl: "https://chatgpt.com/pricing" },
  {
    id: "gemini", name: "Google Gemini", logo: { kind: "bot", id: "gemini" }, signIn: { kind: "account", provider: "gemini" },
    plansUrl: "https://gemini.google/subscriptions/", dataAccess: "google",
  },
  { id: "grok", name: "Grok", logo: { kind: "bot", id: "grok" }, signIn: { kind: "account", provider: "grok" }, plansUrl: "https://grok.com/plans" },
  // Copilot Pro and Microsoft 365 Copilot work only inside Microsoft's own
  // apps: Microsoft offers no sign-in or API that lets another app use them.
  {
    id: "microsoftCopilot", name: "Microsoft Copilot", logo: { kind: "letter", letter: "M" }, signIn: { kind: "unavailable", blocker: "provider" },
    plansUrl: "https://www.microsoft.com/microsoft-365/copilot", dataAccess: "microsoft",
  },
  // GitHub Copilot signs in with a GitHub device code inside Atomic and runs
  // on Copilot's OpenAI-compatible API (server/drivers/github-copilot.ts).
  { id: "githubCopilot", name: "GitHub Copilot", logo: { kind: "letter", letter: "G" }, signIn: { kind: "account", provider: "githubCopilot" }, plansUrl: "https://github.com/features/copilot/plans" },
  // Meta allows the Muse Code plan's credential for Muse Code only, so the
  // plan signs in through the Muse Code CLI (`muse login`, a Meta account)
  // and runs there. The pay-per-use Meta Model API key is a separate account
  // on the API keys tab.
  { id: "meta", name: "Meta Muse Code", logo: { kind: "preset", preset: "meta" }, signIn: { kind: "engine", driver: "museCode" }, plansUrl: "https://dev.meta.ai/docs/muse-code/subscriptions" },
  { id: "cursor", name: "Cursor", logo: { kind: "bot", id: "cursor" }, signIn: { kind: "engine", driver: "cursorAgent" }, plansUrl: "https://cursor.com/pricing" },
  { id: "kimi", name: "Kimi", logo: { kind: "bot", id: "kimi" }, signIn: { kind: "account", provider: "kimi" }, plansUrl: "https://www.kimi.com/code" },
  {
    id: "qwen", name: "Qwen", logo: { kind: "bot", id: "qwen" }, signIn: { kind: "account", provider: "qwenCodingPlan" },
    plansUrl: "https://www.alibabacloud.com/help/en/model-studio/coding-plan",
  },
  // Nous Research needs only a Nous Portal API key. Hermes is Nous's own
  // harness, not the sign-in, and setup never installs it (Erick, 2026-11-08).
  { id: "nous", name: "Nous Research", logo: { kind: "bot", id: "nous" }, signIn: { kind: "account", provider: "nous" }, plansUrl: "https://portal.nousresearch.com/" },
  { id: "opencode", name: "OpenCode Go", logo: { kind: "driver", driver: "opencodeGo" }, signIn: { kind: "account", provider: "opencodeGo" }, plansUrl: "https://opencode.ai/go" },
  { id: "ollama", name: "Ollama Cloud", logo: { kind: "driver", driver: "ollamaCloud" }, signIn: { kind: "account", provider: "ollamaCloud" }, plansUrl: "https://ollama.com/pricing" },
  { id: "droid", name: "Factory Droid", logo: { kind: "driver", driver: "droidAgent" }, signIn: { kind: "account", provider: "droid" }, plansUrl: "https://factory.com/pricing" },
  // Le Chat Pro and Team are now Mistral Vibe plans, used in Mistral's own
  // coding agent: Atomic runs `vibe-acp` and signs in with Vibe's own
  // browser sign-in (server/drivers/acp/vibe.ts).
  { id: "mistral", name: "Mistral Vibe", logo: { kind: "bot", id: "mistral" }, signIn: { kind: "engine", driver: "vibeAgent" }, plansUrl: "https://mistral.ai/pricing" },
  { id: "perplexity", name: "Perplexity", logo: { kind: "preset", preset: "perplexity" }, signIn: { kind: "unavailable", blocker: "provider" } },
  // The M Plan key is meant for any tool (platform.minimax.io/docs/m-plan/faq).
  {
    id: "minimax", name: "MiniMax M Plan", logo: { kind: "letter", letter: "M" }, signIn: { kind: "account", provider: "minimaxPlan" },
    plansUrl: "https://www.minimax.io/m-plan",
  },
  { id: "zai", name: "Z.ai GLM Coding Plan", logo: { kind: "letter", letter: "Z" }, signIn: { kind: "account", provider: "zai" }, plansUrl: "https://z.ai/subscribe" },
]);

export function subscriptionCatalogEntry(id: string): SubscriptionCatalogEntry | undefined {
  return SUBSCRIPTION_CATALOG.find((entry) => entry.id === id);
}

/** The catalog entry that lists this account provider's accounts. */
export function catalogEntryForAccountProvider(providerId: string): SubscriptionCatalogEntry | undefined {
  return SUBSCRIPTION_CATALOG.find((entry) => entry.signIn.kind === "account" && entry.signIn.provider === providerId);
}
