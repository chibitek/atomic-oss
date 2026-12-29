import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ConfigStatus } from "@/state/store";
import { engineName } from "./ModelPicker";
import { ACCOUNT_PROVIDERS, type Billing } from "../../shared/provider-accounts";
import { ProviderAccountList, ProviderCard, type ProviderRow } from "./ProviderAccounts";

const fixture = vi.hoisted(() => ({ instances: [], bots: [] as Bot[], config: null as Partial<ConfigStatus> | null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: fixture, dispatch: () => {}, refreshInstances: async () => {} }),
}));
afterEach(() => vi.unstubAllGlobals());

const render = (provider: ProviderRow) => {
  vi.stubGlobal("window", {});
  return renderToStaticMarkup(createElement(ProviderCard, { provider, onChanged: async () => {} }));
};

describe("Settings → Engines → AI provider accounts", () => {
  it("lists each Perplexity account with its key status and actions", () => {
    fixture.bots = [{ modelSelection: { instanceId: "openai-compat-b" } } as Bot];
    const html = render({
      id: "perplexity", kind: "apiKey", label: "Perplexity API", billing: "payPerUse", driver: "openai-compat", icon: "perplexity",
      keyUrl: "https://www.perplexity.ai/account/api/keys",
      accounts: [
        { instanceId: "openai-compat-a", displayName: "Work", removable: true, signedIn: null, keyConfigured: true },
        { instanceId: "openai-compat-b", displayName: "Personal", removable: true, signedIn: null, keyConfigured: false },
      ],
    });
    expect(html).toContain("Perplexity API");
    expect(html).toContain("Work");
    expect(html).toContain("Key saved");
    expect(html).toContain("No key yet");
    expect(html).toContain("Replace key");
    expect(html).toContain("Add account");
    expect(html).toContain("1 bot(s) use this account");
    expect(html.match(/>Test</g)).toHaveLength(2); // every account row: one real turn (AccountTest.test.ts)
  });

  it("shows the sign-in command for an account that has not signed in", () => {
    fixture.bots = [];
    const html = render({
      id: "codex", kind: "signIn", label: "ChatGPT (Codex)", billing: "subscription", driver: "codex",
      accounts: [
        { instanceId: "codex", displayName: "Codex", removable: false, signedIn: true },
        { instanceId: "codex-2", displayName: "Home", removable: true, signedIn: false, signInCommand: "(export CODEX_HOME='/x'; 'codex' 'login')" },
      ],
    });
    expect(html).toContain("Signed in");
    expect(html).toContain("Not signed in yet");
    expect(html).toContain("CODEX_HOME=");
    expect(html.match(/>Remove</g)).toHaveLength(1);
  });

  it("names added accounts with their provider in the bot engine picker", () => {
    expect(engineName({ displayName: "Work", providerAccount: { provider: "perplexity", label: "Perplexity API", kind: "apiKey" } }))
      .toBe("Perplexity API · Work");
    expect(engineName({ displayName: "Perplexity API (team)", providerAccount: { provider: "perplexity", label: "Perplexity API", kind: "apiKey" } }))
      .toBe("Perplexity API (team)");
    expect(engineName({ displayName: "Codex" })).toBe("Codex");
  });

  it("lists plans that use a key under Subscriptions, never with the pay-per-use APIs", () => {
    const providers: ProviderRow[] = ACCOUNT_PROVIDERS.map((provider) => ({
      id: provider.id, kind: provider.kind, label: provider.label, billing: provider.billing, driver: provider.driver,
      ...(provider.kind === "apiKey" ? { keyUrl: provider.keyUrl, ...(provider.deviceSignIn ? { deviceSignIn: provider.deviceSignIn } : {}) } : {}), accounts: [],
    }));
    const tab = (billing: Billing) => {
      vi.stubGlobal("window", {});
      return renderToStaticMarkup(createElement(ProviderAccountList, { providers, billing, onChanged: async () => {} }));
    };
    const subscriptions = tab("subscription");
    const payPerUse = tab("payPerUse");
    for (const plan of ["Qwen Coding Plan", "MiniMax M Plan", "Z.ai GLM Coding Plan", "Ollama Cloud", "OpenCode Go", "Nous Research"]) {
      expect(subscriptions).toContain(plan);
      expect(payPerUse).not.toContain(plan);
    }
    // Ollama's plans include a monthly credit, so its line says what happens to it.
    expect(subscriptions.match(/Subscription · uses your plan key/g)).toHaveLength(5);
    expect(subscriptions).toContain("Subscription · monthly credit included, unused credit is lost at month end, then billed per use");
    expect(subscriptions.match(/Get your plan key/g)).toHaveLength(6);
    expect(subscriptions).not.toContain("Get an API key");
    expect(subscriptions).toContain("Flat monthly plan from Alibaba. Paste the plan key from Model Studio.");
    expect(subscriptions).toContain("Subscription · sign in with your account");
    expect(subscriptions).not.toContain("Billed per use");
    // A Nous Portal key counts as the Nous subscription (Erick, 2026-11-15).
    for (const api of ["Anthropic API", "OpenAI API", "Perplexity API", "xAI API", "Mistral API", "Meta Muse API"]) {
      expect(payPerUse).toContain(api);
      expect(subscriptions).not.toContain(api);
    }
    // GitHub Copilot is a subscription signed in with a device code: no key link.
    expect(subscriptions).toContain("GitHub Copilot");
    expect(payPerUse).not.toContain("GitHub Copilot");
    for (const api of ["OpenRouter", "Hugging Face", "DeepSeek", "Together AI", "Fireworks AI", "Amazon Bedrock", "Azure OpenAI", "Google Vertex AI", "Abliteration"]) expect(payPerUse).toContain(api);
    expect(payPerUse.match(/Billed per use by the provider/g)).toHaveLength(17);
    expect(payPerUse).not.toContain("Subscription");
  });

  it("lists the free tiers on their own tab with a direct sign-up link to each provider", () => {
    const providers: ProviderRow[] = ACCOUNT_PROVIDERS.map((provider) => ({
      id: provider.id, kind: provider.kind, label: provider.label, billing: provider.billing, driver: provider.driver,
      ...(provider.kind === "apiKey" ? { keyUrl: provider.keyUrl } : {}), ...(provider.signupUrl ? { signupUrl: provider.signupUrl } : {}), accounts: [],
    }));
    vi.stubGlobal("window", {});
    const free = renderToStaticMarkup(createElement(ProviderAccountList, { providers, billing: "free", onChanged: async () => {} }));
    const links = [...free.matchAll(/href="([^"]+)"[^>]*>Sign up free</g)].map((match) => new URL(match[1]!).hostname);
    expect(links.sort()).toEqual(["aistudio.google.com", "build.nvidia.com", "cloud.cerebras.ai", "console.groq.com", "openrouter.ai"]);
    expect(free.match(/Using free may cause data from that session to be trained on by a vendor\./g)).toHaveLength(6);
    expect(free).not.toContain("Anthropic API");
    expect(free).not.toContain("Billed per use");
  });
  it("shows the key saved before accounts existed as the first row of its provider card, not as a separate row", () => {
    fixture.bots = [];
    fixture.config = { ollamaCloud: { configured: true }, opencodeGo: { configured: false } } as Partial<ConfigStatus>;
    const ollama = render({
      id: "ollamaCloud", kind: "apiKey", label: "Ollama Cloud", billing: "subscription", driver: "ollamaCloud", icon: "ollama",
      keyUrl: "https://ollama.com/settings/keys", keyTest: { provider: "ollamaCloud" },
      accounts: [{ instanceId: "ollama-cloud-2", displayName: "Office", removable: true, signedIn: null, keyConfigured: true }],
    });
    expect(ollama).toContain('data-main-key="ollamaCloud"');
    expect(ollama.indexOf("Main key")).toBeLessThan(ollama.indexOf("Office"));
    expect(ollama).toContain("The key you saved first.");
    expect(ollama).toContain('placeholder="••••••••  (paste to replace)"');
    expect(ollama).toContain(">Test<");
    expect(ollama.match(/Subscription · monthly credit included/g)).toHaveLength(1);

    const opencode = render({
      id: "opencodeGo", kind: "apiKey", label: "OpenCode Go", billing: "subscription", driver: "opencodeGo",
      keyUrl: "https://opencode.ai/docs/providers/", accounts: [],
    });
    expect(opencode).toContain('data-main-key="opencodeGo"');
    expect(opencode).not.toContain(">Test<");

    const qwen = render({ id: "qwenCodingPlan", kind: "apiKey", label: "Qwen Coding Plan", billing: "subscription", driver: "openai-compat", accounts: [] });
    expect(qwen).not.toContain("data-main-key");
    fixture.config = null;
  });
});
