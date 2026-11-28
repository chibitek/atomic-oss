// The one model-default registry for Atomic's dedicated frontier-provider
// bots (the subscription bots in shared/subscription-bots.ts). macOS and
// Windows read it through the server (both run server/), and iOS reads a
// generated copy (ios/Sources/CompanionCore/FrontierModelDefaults.swift,
// written by `pnpm gen:frontier-defaults`; a test fails when it drifts).
//
// Rule (Erick, 2026-10-07): each provider's bot starts on that provider's
// latest flagship model at medium effort. Plain data, no model call: the
// server picks it when the account offers it, else keeps the old choice.
//
// Every model id below was checked on 2026-10-07 against the provider's
// own documentation. Sources, one per provider (also in `sources` below):
//   Anthropic  https://docs.anthropic.com/en/docs/about-claude/models/overview
//              https://code.claude.com/docs/en/model-config
//   OpenAI     https://platform.openai.com/docs/models
//              https://developers.openai.com/codex/models
//   Google     https://ai.google.dev/gemini-api/docs/models
//              https://ai.google.dev/gemini-api/docs/latest-model
//   xAI        https://docs.x.ai/docs/models
//   Moonshot   https://platform.kimi.ai/docs/llms.txt
//              https://www.kimi.com/code/docs/en/kimi-code/models.html
//   Qwen       https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/
// When a provider ships a new flagship, change the id here, cite the page,
// update `verifiedOn`, and run `pnpm gen:frontier-defaults`.
//
// `canReadImages` (spec decision 12, Watch-Along): whether the flagship
// accepts images in a prompt, checked on IMAGES_VERIFIED_ON against the page
// cited in `imageSources`. Pause and ask sends a frame only to a model with
// the flag set.
//
// The `ios` block records what each provider allows for using a person's own
// consumer subscription from a third-party phone app (docs/chibitek/ios-frontier-models.md).
import { EFFORT_LEVELS, type EffortLevel } from "./wire.ts";
import type { SubscriptionProviderId } from "./subscription-bots.ts";

export const FRONTIER_DEFAULTS_VERIFIED_ON = "2026-10-07";
export const FRONTIER_DEFAULT_EFFORT: EffortLevel = "medium";
export const IMAGES_VERIFIED_ON = "2026-10-13";

/** How a person's own subscription can reach a frontier model from the
 * iPhone or iPad app. Provider accounts and API keys stay on the paired
 * computer (a phone may not change API keys, companion/src/routes.ts); the
 * phone never stores one:
 * - `pairedComputer`: through the provider's own signed-in app on the paired
 *   computer (Claude Code, Codex, Gemini CLI or Antigravity, the Grok CLI). The
 *   phone never holds the subscription credential.
 * - `subscriptionKey`: the plan issues a key meant for third-party tools; it
 *   can be added as an API key in Atomic on the computer.
 * - `approvalRequired`: the provider has a sign-in for third-party apps, but
 *   Chibitek must be approved (or registered) before shipping it.
 * - `partnersOnly`: only named partner apps may use subscription sign-in. */
export type IosSubscriptionPath = "pairedComputer" | "subscriptionKey" | "approvalRequired" | "partnersOnly";

export interface FrontierIosPolicy {
  /** Can a third-party app sign in to this consumer subscription directly? */
  directSignIn: "notAllowed" | "approvalRequired" | "partnersOnly" | "allowedViaKey";
  /** What Atomic does on iOS today. */
  path: IosSubscriptionPath;
  /** One plain sentence for the phone's Frontier models screen. */
  summary: string;
  sources: readonly string[];
}

export interface FrontierModelDefault {
  provider: SubscriptionProviderId;
  vendor: string;
  /** The flagship model id, or null when none could be verified (the old
   * default is kept and the gap is listed in `note`). */
  model: string | null;
  label: string | null;
  /** Medium, unless the provider has no medium level (then null and the
   * CLI keeps its own default). */
  effort: EffortLevel | null;
  /** Engines whose model id differs from the provider's API id. A null
   * effort here means the effort is part of the id. */
  drivers?: Readonly<Record<string, { model: string; effort: EffortLevel | null }>>;
  /** Next best ids, in order, for an account that does not offer the flagship. */
  fallbacks: readonly string[];
  sources: readonly string[];
  /** The flagship (and its engine-specific ids) accepts images in a prompt.
   * Null when there is no flagship. Fallbacks are not covered. */
  canReadImages: boolean | null;
  /** The page that says so. */
  imageSources: readonly string[];
  note: string;
  ios: FrontierIosPolicy;
}

export const FRONTIER_MODEL_DEFAULTS: readonly FrontierModelDefault[] = Object.freeze([
  {
    provider: "claude",
    vendor: "Anthropic",
    model: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    effort: "medium",
    fallbacks: ["claude-opus-5"],
    sources: [
      "https://docs.anthropic.com/en/docs/about-claude/models/overview",
      "https://code.claude.com/docs/en/model-config",
    ],
    canReadImages: true,
    imageSources: ["https://platform.claude.com/docs/en/about-claude/models/overview"],
    note: "Opus 5.5 is Anthropic's current top Opus and Claude Code's default on Pro and Max, at medium effort. Claude Fable 5.1 ranks above it but is a separate line that can bill usage credits, so it is not the default.",
    ios: {
      directSignIn: "notAllowed",
      path: "pairedComputer",
      summary: "Anthropic does not let third-party apps offer Claude sign-in or use Pro or Max plans on a person's behalf, so your Claude plan works through Claude Code on your paired computer. For pay-per-use instead, add an Anthropic API key in Atomic on your computer.",
      sources: ["https://code.claude.com/docs/en/legal-and-compliance"],
    },
  },
  {
    provider: "chatgpt",
    vendor: "OpenAI",
    model: "gpt-6-astra",
    label: "GPT-6 Astra",
    effort: "medium",
    fallbacks: ["gpt-6.1-sol", "gpt-6-sol"],
    sources: [
      "https://platform.openai.com/docs/models",
      "https://developers.openai.com/codex/models",
    ],
    canReadImages: true,
    imageSources: ["https://developers.openai.com/api/docs/models/gpt-6-astra"],
    note: "GPT-6 Astra is OpenAI's flagship and is offered in the Codex CLI with ChatGPT sign-in. Accounts without it fall back to GPT-6.1 Sol, then GPT-6 Sol.",
    ios: {
      directSignIn: "approvalRequired",
      path: "pairedComputer",
      summary: "Sign in with ChatGPT can share a Plus or Pro plan with open-source and locally run apps; paid or hosted apps must request access first. Until Chibitek is approved, your ChatGPT plan works through Codex on your paired computer.",
      sources: [
        "https://developers.openai.com/siwc/quickstart",
        "https://developers.openai.com/siwc/token-sharing-open-source",
        "https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt",
      ],
    },
  },
  {
    provider: "gemini",
    vendor: "Google",
    model: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    effort: "medium",
    drivers: {
      // Antigravity names its thinking level in the model id.
      antigravityAgent: { model: "gemini-3.8-flash-medium", effort: null },
      geminiAgent: { model: "gemini-3.8-flash", effort: null },
    },
    fallbacks: ["gemini-3.1-pro-preview"],
    sources: [
      "https://ai.google.dev/gemini-api/docs/models",
      "https://ai.google.dev/gemini-api/docs/latest-model",
    ],
    canReadImages: true,
    imageSources: ["https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash"],
    note: "Gemini 3.8 Flash is Google's newest generally available top model, its recommended model for new work and the Antigravity default, with medium thinking by default. Google has no newer Pro than the Gemini 3.1 Pro preview. Gemini CLI with Google sign-in may still hide 3.8 Flash behind an experiment flag; the old default is kept then.",
    ios: {
      directSignIn: "notAllowed",
      path: "pairedComputer",
      summary: "Google says using Gemini CLI's Google sign-in from third-party software breaks its terms, so your Google AI plan works through Gemini CLI or Antigravity on your paired computer. For pay-per-use instead, add a Gemini API key in Atomic on your computer.",
      sources: ["https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md"],
    },
  },
  {
    provider: "grok",
    vendor: "xAI",
    model: "grok-4.7",
    label: "Grok 4.7",
    effort: "medium",
    fallbacks: ["grok-4.6"],
    sources: ["https://docs.x.ai/docs/models"],
    canReadImages: true,
    imageSources: ["https://docs.x.ai/docs/models/grok-4.7"],
    note: "xAI calls Grok 4.7 its most capable model, for code and chat.",
    ios: {
      directSignIn: "partnersOnly",
      path: "pairedComputer",
      summary: "xAI lets SuperGrok and X Premium+ plans sign in only in partner apps it has announced, so your plan works through the Grok CLI on your paired computer. For pay-per-use instead, add an xAI API key in Atomic on your computer.",
      sources: ["https://x.ai/news/grok-kilocode", "https://docs.warp.dev/agents/inference/grok-subscription/"],
    },
  },
  {
    provider: "kimi",
    vendor: "Moonshot AI",
    model: "kimi-code/k3",
    label: "Kimi K3",
    effort: null,
    fallbacks: ["kimi-code/k3-256k"],
    sources: [
      "https://platform.kimi.ai/docs/llms.txt",
      "https://www.kimi.com/code/docs/en/kimi-code/models.html",
    ],
    canReadImages: true,
    imageSources: ["https://platform.kimi.ai/docs/llms.txt"],
    note: "K3 is Kimi's flagship (Kimi Code id kimi-code/k3). It has no medium level (only low, high and max), so the effort is left to Kimi Code's own default.",
    ios: {
      directSignIn: "allowedViaKey",
      path: "subscriptionKey",
      summary: "Kimi Code members can create a Kimi Code API key for third-party tools, so a Kimi plan works through Kimi Code on your paired computer or as a Kimi Code key added in Atomic on your computer.",
      sources: ["https://www.kimi.com/code/docs/en/"],
    },
  },
  {
    provider: "qwen",
    vendor: "Alibaba Cloud",
    model: null,
    label: null,
    effort: null,
    fallbacks: [],
    sources: ["https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/"],
    canReadImages: null,
    imageSources: [],
    note: "Not changed: Qwen's docs list several current models (qwen3.7-plus, qwen3-max-2026-01-23) without naming one flagship, so the existing default stays until one can be verified.",
    ios: {
      directSignIn: "allowedViaKey",
      path: "subscriptionKey",
      summary: "Qwen's free sign-in ended on 2026-04-15. The Alibaba Cloud Coding Plan gives a plan key, which works through Qwen Code on your paired computer or as a key added in Atomic on your computer.",
      sources: ["https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/"],
    },
  },
  {
    provider: "meta",
    vendor: "Meta",
    model: "muse-wonder-1.0",
    label: "Muse Wonder 1.0",
    effort: "medium",
    fallbacks: ["muse-spark-1.3", "muse-spark-1.2"],
    sources: [
      "https://dev.meta.ai/docs/models",
      "https://dev.meta.ai/docs/muse-code/configuration",
    ],
    canReadImages: true,
    imageSources: ["https://dev.meta.ai/docs/models#muse-wonder"],
    note: "Muse Wonder 1.0 is Meta's flagship and every Muse Code plan offers it (in preview on 2026-10-23). Accounts without it fall back to Muse Spark 1.3, then 1.2. Muse Code's own default is muse-spark-1.2 at high effort.",
    ios: {
      directSignIn: "notAllowed",
      path: "pairedComputer",
      summary: "Meta allows the Muse Code plan's credential for Muse Code only, so your plan works through Muse Code on your paired computer. For pay-per-use instead, add a Meta Muse API key in Atomic on your computer.",
      sources: ["https://dev.meta.ai/docs/muse-code/subscriptions"],
    },
  },
  {
    provider: "mistral",
    vendor: "Mistral AI",
    model: "mistral-medium-3.5",
    label: "Mistral Medium 3.5",
    effort: "medium",
    fallbacks: [],
    sources: ["https://docs.mistral.ai/vibe/code/cli/install-setup", "https://github.com/mistralai/mistral-vibe"],
    canReadImages: true,
    imageSources: ["https://github.com/mistralai/mistral-vibe"],
    note: "Mistral Medium 3.5 is Mistral Vibe's own default (alias mistral-medium-3.5, 256K context, images accepted; Vibe 3.0.2 on 2026-10-23). Vibe offers thinking off or high, not medium, so the effort is left to Vibe.",
    ios: {
      directSignIn: "notAllowed",
      path: "pairedComputer",
      summary: "A Vibe Pro or Team plan signs in to Mistral Vibe, so it works through Mistral Vibe on your paired computer. A Mistral API key is billed separately, per use.",
      sources: ["https://docs.mistral.ai/vibe/code/cli/api-keys-profiles"],
    },
  },
  {
    provider: "minimax",
    vendor: "MiniMax",
    model: "MiniMax-M3.1-Flash",
    label: "MiniMax M3.1 Flash",
    effort: "medium",
    fallbacks: ["MiniMax-M3", "MiniMax-M2.7"],
    sources: ["https://platform.minimax.io/docs/m-plan/other-tools.md", "https://platform.minimax.io/docs/m-plan/faq.md"],
    canReadImages: false,
    imageSources: ["https://platform.minimax.io/docs/m-plan/other-tools.md"],
    note: "MiniMax-M3.1-Flash is the model the M Plan's setup guides use (2026-10-23); accounts without it fall back to MiniMax-M3, then M2.7. Its docs do not say it reads images, so Atomic sends it text only.",
    ios: {
      directSignIn: "allowedViaKey",
      path: "subscriptionKey",
      summary: "The MiniMax M Plan gives a plan key meant for any tool, so it works as an M Plan key added in Atomic on your computer.",
      sources: ["https://platform.minimax.io/docs/m-plan/faq.md"],
    },
  },
  {
    provider: "zai",
    vendor: "Z.ai",
    model: "glm-5.3",
    label: "GLM 5.3",
    effort: "medium",
    // Typed, so the array literal does not widen other entries' `drivers`.
    drivers: { hermesAgent: { model: "zai:glm-5.3", effort: "medium" } } as FrontierModelDefault["drivers"],
    fallbacks: [],
    sources: ["https://docs.z.ai/devpack/faq.md", "https://docs.z.ai/devpack/tool/others.md"],
    canReadImages: false,
    imageSources: ["https://docs.z.ai/devpack/faq.md"],
    note: "GLM-5.3 is the GLM Coding Plan's flagship: Z.ai routes GLM-5.2 and 5.1 requests to it (2026-10-23). Hermes names it zai:glm-5.3. GLM's vision models are separate, so Atomic sends it text only.",
    ios: {
      directSignIn: "partnersOnly",
      path: "pairedComputer",
      summary: "Z.ai allows the GLM Coding Plan only in the tools it lists, Hermes Agent among them, so your plan works through Hermes on your paired computer.",
      sources: ["https://docs.z.ai/devpack/usage-policy.md"],
    },
  },
] satisfies FrontierModelDefault[]);

export function frontierModelDefault(provider: string | undefined): FrontierModelDefault | undefined {
  return FRONTIER_MODEL_DEFAULTS.find((entry) => entry.provider === provider);
}

/** The model a new bot for this provider starts on, given what its account
 * offers and the efforts its engine accepts: the flagship when offered, else
 * the first offered fallback, else undefined (the caller keeps its old
 * choice). Pure and deterministic. */
export function pickFrontierModel(input: {
  provider: string | undefined;
  driverKind: string;
  offered: readonly string[];
  effortLevels?: readonly string[];
}): { model: string; effort?: EffortLevel } | undefined {
  const entry = frontierModelDefault(input.provider);
  if (!entry?.model) return undefined;
  const offered = new Set(input.offered.map((id) => id.toLowerCase()));
  const driver = entry.drivers?.[input.driverKind];
  const preferred = driver ?? { model: entry.model, effort: entry.effort };
  const candidates = [preferred, ...entry.fallbacks.map((model) => ({ model, effort: entry.effort }))];
  const hit = candidates.find((candidate) => offered.has(candidate.model.toLowerCase()));
  if (!hit) return undefined;
  const effort = hit.effort && input.effortLevels?.includes(hit.effort) ? hit.effort : undefined;
  return effort ? { model: hit.model, effort } : { model: hit.model };
}

/** Whether a model accepts images, from the registry: true or false for a
 * provider's flagship (by its API id or an engine-specific id), undefined
 * for a model the registry does not list. */
export function modelCanReadImages(model: string | undefined): boolean | undefined {
  const id = model?.toLowerCase();
  if (!id) return undefined;
  const entry = FRONTIER_MODEL_DEFAULTS.find((candidate) => candidate.model?.toLowerCase() === id ||
    Object.values(candidate.drivers ?? {}).some((driver) => driver.model.toLowerCase() === id));
  return entry?.canReadImages ?? undefined;
}

/** Registry problems, for the test and the generator: an empty list is healthy. */
export function frontierRegistryProblems(entries: readonly FrontierModelDefault[] = FRONTIER_MODEL_DEFAULTS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const https = (url: string) => /^https:\/\/[\w.-]+\//.test(url);
  for (const entry of entries) {
    if (seen.has(entry.provider)) problems.push(`${entry.provider}: listed twice`);
    seen.add(entry.provider);
    if (!entry.sources.length || !entry.sources.every(https)) problems.push(`${entry.provider}: needs https sources`);
    if (!entry.ios.sources.length || !entry.ios.sources.every(https)) problems.push(`${entry.provider}: ios needs https sources`);
    if (entry.effort !== null && !(EFFORT_LEVELS as readonly string[]).includes(entry.effort)) problems.push(`${entry.provider}: bad effort`);
    if (entry.model === null && entry.label !== null) problems.push(`${entry.provider}: label without model`);
    if (entry.model !== null && !/^[\w./-]{2,80}$/.test(entry.model)) problems.push(`${entry.provider}: bad model id`);
    if ((entry.model === null) !== (entry.canReadImages === null)) problems.push(`${entry.provider}: canReadImages must be set exactly when there is a model`);
    if (entry.canReadImages !== null && (!entry.imageSources.length || !entry.imageSources.every(https))) problems.push(`${entry.provider}: canReadImages needs https sources`);
    const text = JSON.stringify(entry);
    if (text.includes("\u2014")) problems.push(`${entry.provider}: em dash`);
  }
  return problems;
}
