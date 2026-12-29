// What happens to a prompt after it leaves Atomic, per provider: one short
// label on the engine cards (Settings → Engines) and in the model picker's
// tooltip. The table is read from each provider's own terms or docs, with the
// page it came from and the day it was read, so the label can be checked and
// refreshed. Second interview scope, item 3a (2026-11-24).
//
// Rules, so a label never claims more than the source says:
// - `contract`: the provider's business terms (or the data addendum they
//   bring in) say it will not train on API prompts or replies. The provider
//   still sees them and may keep abuse logs for a while.
// - `promise`: the provider's own docs or policy say it does not train by
//   default, but that is a published policy or a setting, not a signed term,
//   or it routes to other companies whose terms differ.
// - `mayTrain`: the terms let the provider keep or train on prompts unless a
//   setting or plan says otherwise (consumer plans, free tiers).
// - `unreviewed`: nobody has read this provider's terms for Atomic yet.
//   Treated as unknown, never as safe.
// - `local`: the model runs on a local model server (Ollama, LM Studio, ...),
//   so the prompt does not go to an AI company.
// - `hardwareProven`: reserved for a confidential-inference lane, where an
//   attestation check passed for that turn. No provider in Atomic can earn it
//   today: there is no attestation check anywhere in Atomic, and a plain HTTPS
//   call to a confidential-inference provider (Tinfoil, Privatemode, NEAR AI,
//   Phala, Prem) skips attestation. Those providers also run open-weight
//   models only. No static entry may claim it; only a per-turn check could.
import { ACCOUNT_PROVIDERS, accountProvider, signInProviderForDriver } from "./provider-accounts.ts";
import { modelHost } from "./engine-choices.ts";

export type DataPrivacy = "local" | "hardwareProven" | "contract" | "promise" | "mayTrain" | "unreviewed";

/** The labels a provider can hold in the table. `local` comes from where a
 * model runs and `hardwareProven` only from a per-turn attestation, so
 * neither can be written here. */
export type ProviderPrivacyLevel = Exclude<DataPrivacy, "local" | "hardwareProven">;

export interface ProviderPrivacy {
  level: ProviderPrivacyLevel;
  /** One plain line on why, for the docs and reviewers. */
  note: string;
  /** The provider page the label was read from. Absent only when unreviewed. */
  source?: string;
  /** The day the source was read (ET). */
  checked?: string;
}

const READ = "2026-11-24";
const unreviewed: ProviderPrivacy = { level: "unreviewed", note: "Terms not reviewed for Atomic yet." };

/** Every provider account in shared/provider-accounts.ts, by id. A test fails
 * when a provider is added without an entry here. */
export const PROVIDER_PRIVACY: Readonly<Record<string, ProviderPrivacy>> = {
  // Sign-in subscriptions (consumer plans unless the person's plan says otherwise).
  claude: {
    level: "mayTrain",
    note: "Claude Free, Pro and Max train on chats when the person's model-training setting is on; kept up to 5 years then. Team and Enterprise are under the commercial terms.",
    source: "https://www.anthropic.com/news/updates-to-our-consumer-terms", checked: READ,
  },
  codex: {
    level: "mayTrain",
    note: "Personal ChatGPT plans may be used for training unless the person opts out. ChatGPT Business and Enterprise are not used by default.",
    source: "https://openai.com/policies/how-your-data-is-used-to-improve-model-performance/", checked: READ,
  },
  grok: {
    level: "mayTrain",
    note: "Consumer Grok plans offer a training opt-out (so training is on unless turned off). Grok Business and Enterprise do not train on user content. Read from a third-party summary of xAI's terms.",
    source: "https://actcomp.de/en/compare/grok-xai-vs-mistral-le-chat", checked: READ,
  },
  gemini: unreviewed,
  kimi: unreviewed,
  droid: unreviewed,
  // Pay-per-use and plan keys.
  anthropic: {
    level: "contract",
    note: "Commercial Terms: \"Anthropic may not train models on Customer Content from Services.\"",
    source: "https://www.anthropic.com/legal/commercial-terms", checked: READ,
  },
  openai: {
    level: "contract",
    note: "API data is not used for training unless the organization opts in. Abuse-monitoring logs keep prompts up to 30 days.",
    source: "https://developers.openai.com/api/docs/guides/your-data", checked: READ,
  },
  meta: unreviewed,
  perplexity: unreviewed,
  qwenCodingPlan: unreviewed,
  minimaxPlan: unreviewed,
  zai: unreviewed,
  githubCopilot: {
    level: "mayTrain",
    note: "Copilot Business and Enterprise are not used for training. Copilot Free, Pro and Pro+ interaction data may be used for training unless the person opts out (from 2026-04-24).",
    source: "https://github.blog/news-insights/company-news/updates-to-github-copilot-interaction-data-usage-policy/", checked: READ,
  },
  xai: {
    level: "promise",
    note: "xAI's API FAQ: never trains on API inputs or outputs without explicit permission; requests are kept 30 days for abuse review.",
    source: "https://docs.x.ai/docs/faq/security", checked: READ,
  },
  mistral: {
    level: "mayTrain",
    note: "Commercial Terms 4.2 allow training on products set to opt in by default unless the customer opts out, and on Labs or Preview models. Check the API training toggle.",
    source: "https://legal.mistral.ai/terms/commercial-terms-of-service", checked: READ,
  },
  openrouter: {
    level: "promise",
    note: "OpenRouter routes to many companies; whether a provider may log or train depends on the account's privacy settings and that provider's terms.",
    source: "https://openrouter.ai/docs/guides/privacy/provider-logging", checked: READ,
  },
  huggingface: {
    level: "promise",
    note: "Hugging Face does not store request bodies or train on them, but each request goes to a third-party inference company whose own terms apply.",
    source: "https://huggingface.co/docs/inference-providers/security", checked: READ,
  },
  deepseek: {
    level: "mayTrain",
    note: "Terms of Use 4.3 and the privacy policy let DeepSeek use inputs and outputs, de-identified, to improve its models; the Open Platform terms say nothing either way about API training and there is no data addendum. Data is stored in the People's Republic of China.",
    source: "https://cdn.deepseek.com/policies/en-US/deepseek-terms-of-use.html", checked: READ,
  },
  together: {
    level: "promise",
    note: "Training on customer data is an opt-in setting; new organizations start with zero data retention.",
    source: "https://docs.together.ai/docs/privacy-and-security", checked: READ,
  },
  fireworks: {
    level: "promise",
    note: "Docs: prompts and generations for open models are not logged or stored without opt-in; the Responses API keeps conversations up to 30 days unless store=false. Training is not addressed on this page.",
    source: "https://docs.fireworks.ai/guides/security_compliance/data_handling", checked: READ,
  },
  groq: {
    level: "contract",
    note: "Services Agreement 4.4: \"Groq is not permitted to use Inputs or Outputs for training or fine-tuning\" without the customer's permission. Troubleshooting logs up to 30 days unless zero data retention is on.",
    source: "https://console.groq.com/docs/legal/services-agreement", checked: READ,
  },
  cerebras: {
    level: "contract",
    note: "Terms of Use (Data Usage and Privacy): Service Content is not used to train or fine-tune models. The privacy policy says inference inputs and outputs are not retained.",
    source: "https://www.cerebras.ai/terms-of-service", checked: READ,
  },
  bedrock: {
    level: "contract",
    note: "AWS and model providers do not use Bedrock inputs or outputs to train; model providers cannot see prompts. Some models keep abuse-detection logs up to 30 days.",
    source: "https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html", checked: READ,
  },
  azureOpenai: {
    level: "contract",
    note: "Under the Microsoft Products and Services DPA: prompts and completions are not used to train foundation models and are not available to OpenAI.",
    source: "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy", checked: READ,
  },
  vertexAi: {
    level: "contract",
    note: "Google Cloud Service Specific Terms section 18 (Training Restriction): Customer Data is not used to train models without permission.",
    source: "https://cloud.google.com/security/compliance/ai-trust-and-transparency", checked: READ,
  },
  abliteration: {
    level: "promise",
    note: "Data handling policy: prompts, completions, and images are processed in memory and not stored by default, and are never used to train or fine-tune models. Optional web search/fetch and enterprise DPA have separate terms.",
    source: "https://abliteration.ai/data-handling", checked: "2026-12-23",
  },
  ollamaCloud: unreviewed,
  nous: unreviewed,
  opencodeGo: unreviewed,
  // Permanent free tiers: off by default and never for client-facing bots.
  openrouterFree: {
    level: "mayTrain",
    note: "Some free-model providers log or train on prompts; OpenRouter lets the account block them, separately for free and paid models.",
    source: "https://openrouter.ai/docs/guides/privacy/provider-logging", checked: READ,
  },
  googleAiStudioFree: {
    level: "mayTrain",
    note: "Gemini API Unpaid Services: Google uses prompts and replies to improve its products and human reviewers may read them (paid-tier terms apply in the EEA, Switzerland and the UK).",
    source: "https://ai.google.dev/gemini-api/terms", checked: READ,
  },
  groqFree: {
    level: "promise",
    note: "Groq's data docs say no training without permission for GroqCloud; whether a free account signs the same Services Agreement was not confirmed.",
    source: "https://console.groq.com/docs/your-data", checked: READ,
  },
  cerebrasFree: {
    level: "contract",
    note: "The same Terms of Use cover api.cerebras.ai whatever the plan: Service Content is not used to train or fine-tune models.",
    source: "https://www.cerebras.ai/terms-of-service", checked: READ,
  },
  nvidiaFree: {
    level: "mayTrain",
    note: "NVIDIA API Trial Terms: prompts and outputs are collected, without identifying the user, to improve NVIDIA products and AI models.",
    source: "https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf", checked: READ,
  },
  pollinationsFree: {
    level: "mayTrain",
    note: "Atomic saw an identical cached reply to an identical prompt (2026-11-22), and Pollinations says community-hosted models may log or train on requests.",
    source: "https://pollinations.ai/privacy", checked: READ,
  },
};

/** A provider account's label; unknown ids are unreviewed. */
export function providerPrivacy(providerId: unknown): ProviderPrivacyLevel {
  return typeof providerId === "string" && Object.hasOwn(PROVIDER_PRIVACY, providerId) ? PROVIDER_PRIVACY[providerId]!.level : "unreviewed";
}

/** The label for a model on an engine: a local model server is `local`; an
 * engine added as a provider account takes that provider's label; a sign-in
 * engine (Claude, Codex, Grok, ...) takes its subscription's label. Anything
 * else is unreviewed. Never `hardwareProven`: Atomic has no attestation check. */
export function modelPrivacy(
  instance: { driverKind: string; providerAccount?: { provider: string } },
  option?: { id: string; provider?: string },
): DataPrivacy {
  if (option && modelHost(instance.driverKind, option)?.startsWith("local:")) return "local";
  if (instance.providerAccount) return providerPrivacy(accountProvider(instance.providerAccount.provider)?.id);
  const signIn = signInProviderForDriver(instance.driverKind);
  return signIn ? providerPrivacy(signIn.id) : "unreviewed";
}

/** Ids in the provider table with no entry here (for the test). */
export const providersMissingPrivacy = (): string[] =>
  ACCOUNT_PROVIDERS.map((provider) => provider.id).filter((id) => !Object.hasOwn(PROVIDER_PRIVACY, id));
