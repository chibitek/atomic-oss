import { describe, expect, it } from "vitest";
import { ACCOUNT_PROVIDERS, DRIVER_BILLING, accountProvider, billingWithCredit, engineBilling, planTerms, signInProviderForDriver } from "./provider-accounts.ts";
import { PROVIDER_ICON_PRESETS } from "./provider-icon.ts";

describe("provider account registry", () => {
  it("has one row per provider with the fields its kind needs", () => {
    const ids = ACCOUNT_PROVIDERS.map((provider) => provider.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const provider of ACCOUNT_PROVIDERS) {
      expect(provider.label.trim()).not.toBe("");
      if (provider.icon) expect(PROVIDER_ICON_PRESETS).toContain(provider.icon);
      if (provider.kind === "apiKey") {
        expect(provider.envVar).toMatch(/^[A-Z][A-Z0-9_]+$/);
        expect(provider.keyUrl).toMatch(/^https:\/\//);
        if (provider.config.apiKeyEnv) expect(provider.config.apiKeyEnv).toBe(provider.envVar);
      } else if (provider.homeEnv === null) {
        // Signs in inside Atomic (Antigravity's Google sign-in): no command.
        expect(provider.loginArgs).toEqual([]);
      } else if (provider.id !== "droid") {
        // `droid` alone opens its own sign-in; every other CLI has a login command.
        expect(provider.loginArgs.length).toBeGreaterThan(0);
      }
    }
  });

  it("covers the requested API-key and sign-in providers", () => {
    expect(ACCOUNT_PROVIDERS.filter((provider) => provider.kind === "apiKey").map((provider) => provider.id))
      .toEqual(expect.arrayContaining(["anthropic", "openai", "perplexity", "qwenCodingPlan", "minimaxPlan", "xai", "mistral", "ollamaCloud", "opencodeGo"]));
    expect(signInProviderForDriver("claudeAgent")?.homeEnv).toBe("CLAUDE_CONFIG_DIR");
    expect(signInProviderForDriver("codex")?.homeEnv).toBe("CODEX_HOME");
    expect(signInProviderForDriver("grokAgent")?.homeEnv).toBe("GROK_HOME");
    expect(signInProviderForDriver("antigravityAgent")?.homeEnv).toBeNull();
    expect(signInProviderForDriver("kimiAgent")?.homeEnv).toBe("KIMI_CODE_HOME");
    expect(signInProviderForDriver("droidAgent")?.homeEnv).toBe("FACTORY_HOME_OVERRIDE");
    expect(signInProviderForDriver("mistral")).toBeUndefined();
  });

  it("uses Meta's standard API mode without enabling training contributions", () => {
    expect(accountProvider("meta")).toMatchObject({
      kind: "apiKey", billing: "payPerUse", driver: "openai-compat", icon: "meta",
      config: { url: "https://api.meta.ai/v1", model: "muse-wonder-1.0", apiKeyEnv: "META_API_KEY", provider: "" },
      keyTest: { provider: "openaiCompat", url: "https://api.meta.ai/v1" },
    });
  });

  it("presets Abliteration as a pay-per-use OpenAI-compatible API key provider", () => {
    expect(accountProvider("abliteration")).toMatchObject({
      kind: "apiKey", billing: "payPerUse", driver: "openai-compat", envVar: "ABLIT_KEY",
      config: { url: "https://api.abliteration.ai/v1", apiKeyEnv: "ABLIT_KEY", model: "arlen-1", provider: "" },
      keyTest: { provider: "openaiCompat", url: "https://api.abliteration.ai/v1" },
      keyUrl: "https://abliteration.ai/console", signupUrl: "https://abliteration.ai/pricing",
    });
    expect(engineBilling({ driverKind: "openai-compat", providerAccount: { provider: "abliteration" } })).toBe("payPerUse");
  });

  it("presets Perplexity as an isolated OpenAI-compatible connection", () => {
    const perplexity = accountProvider("perplexity");
    expect(perplexity).toMatchObject({
      kind: "apiKey", driver: "openai-compat", icon: "perplexity",
      config: { url: "https://api.perplexity.ai", model: "sonar-pro", provider: "" },
    });
    expect(accountProvider("__proto__")).toBeUndefined();
  });

  it("routes Z.ai plan keys directly to its coding endpoint with subscription billing", () => {
    expect(accountProvider("zai")).toMatchObject({
      kind: "apiKey", billing: "subscription", driver: "openai-compat", envVar: "ZAI_API_KEY",
      config: { url: "https://api.z.ai/api/coding/paas/v4", apiKeyEnv: "ZAI_API_KEY", model: "glm-5.3", provider: "" },
      keyUrl: "https://z.ai/manage-apikey/apikey-list",
    });
    expect(engineBilling({ driverKind: "openai-compat", providerAccount: { provider: "zai" } })).toBe("subscription");
  });

  it("tells people where to get every provider", () => {
    for (const provider of ACCOUNT_PROVIDERS) {
      if (provider.kind === "signIn") expect(provider.signupUrl).toMatch(/^https:\/\//);
      else expect(provider.keyUrl).toMatch(/^https:\/\//);
    }
  });

  it("says how every provider is paid for", () => {
    for (const provider of ACCOUNT_PROVIDERS) expect(["subscription", "payPerUse", "free"]).toContain(provider.billing);
    const byBilling = (billing: string) => ACCOUNT_PROVIDERS.filter((provider) => provider.billing === billing).map((provider) => provider.id);
    expect(byBilling("subscription")).toEqual(["claude", "codex", "grok", "gemini", "kimi", "droid", "qwenCodingPlan", "minimaxPlan", "zai", "githubCopilot", "ollamaCloud", "nous", "opencodeGo"]);
    // A Nous Portal key counts as the Nous subscription (Erick, 2026-11-15).
    expect(byBilling("payPerUse")).toEqual(["anthropic", "openai", "meta", "perplexity", "xai", "mistral", "openrouter", "huggingface", "deepseek", "together", "fireworks", "groq", "cerebras", "bedrock", "azureOpenai", "vertexAi", "abliteration"]);
    expect(byBilling("free")).toEqual(["openrouterFree", "googleAiStudioFree", "groqFree", "cerebrasFree", "nvidiaFree", "pollinationsFree"]);
    for (const provider of ACCOUNT_PROVIDERS) if (provider.kind === "signIn") expect(provider.billing).toBe("subscription");
  });

  it("bills an engine like the account it was added as, else like its driver", () => {
    expect(engineBilling({ driverKind: "claudeAgent" })).toBe("subscription");
    expect(engineBilling({ driverKind: "claudeAgent", providerAccount: { provider: "anthropic" } })).toBe("payPerUse");
    expect(engineBilling({ driverKind: "openai-compat" })).toBe("payPerUse");
    expect(engineBilling({ driverKind: "openai-compat", providerAccount: { provider: "qwenCodingPlan" } })).toBe("subscription");
    expect(engineBilling({ driverKind: "minimax" })).toBe("payPerUse");
    expect(engineBilling({ driverKind: "minimax", providerAccount: { provider: "minimaxPlan" } })).toBe("subscription");
    expect(engineBilling({ driverKind: "ollamaCloud" })).toBe("subscription");
    expect(engineBilling({ driverKind: "opencodeGo" })).toBe("subscription");
    expect(engineBilling({ driverKind: "mistral" })).toBe("payPerUse");
    expect(engineBilling({ driverKind: "appleIntelligence" })).toBeUndefined();
    expect(engineBilling({ driverKind: "toString" })).toBeUndefined();
    for (const provider of ACCOUNT_PROVIDERS) {
      if (provider.kind === "signIn") expect(DRIVER_BILLING[provider.driver]).toBe("subscription");
    }
  });
});

describe("plan terms", () => {
  it("reads terms from billing unless a provider names its own", () => {
    expect(planTerms(accountProvider("claude")!)).toEqual({ kind: "signIn" });
    expect(planTerms(accountProvider("qwenCodingPlan")!)).toEqual({ kind: "flatPlan" });
    expect(planTerms(accountProvider("anthropic")!)).toEqual({ kind: "perToken" });
    expect(planTerms(accountProvider("groqFree")!)).toEqual({ kind: "free" });
    expect(planTerms(accountProvider("ollamaCloud")!)).toEqual({ kind: "includedCredit", unusedCredit: "expires", afterCredit: "overage" });
  });

  it("keeps every named plan's billing consistent with its terms while credit is left", () => {
    for (const provider of ACCOUNT_PROVIDERS) {
      expect(billingWithCredit(planTerms(provider))).toBe(provider.billing);
    }
  });

  it("moves an included-credit plan with overage to pay per use only once the credit is gone", () => {
    const ollama = planTerms(accountProvider("ollamaCloud")!);
    expect(billingWithCredit(ollama, 1000)).toBe("subscription");
    expect(billingWithCredit(ollama, 0.01)).toBe("subscription");
    expect(billingWithCredit(ollama, 0)).toBe("payPerUse");
    expect(billingWithCredit(ollama, -3)).toBe("payPerUse");
    // A plan that pauses at its credit stays a subscription and runs out like one.
    expect(billingWithCredit({ kind: "includedCredit", unusedCredit: "expires", afterCredit: "stops" }, 0)).toBe("subscription");
    expect(billingWithCredit({ kind: "flatPlan" }, 0)).toBe("subscription");
    expect(billingWithCredit({ kind: "perToken" }, 50)).toBe("payPerUse");
  });
});
