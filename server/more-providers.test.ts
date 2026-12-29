// The eight pay-per-use providers added together: DeepSeek, Together AI,
// Fireworks AI, the paid Groq and Cerebras tiers, Amazon Bedrock, Azure OpenAI
// and Google Vertex AI. Each keeps its key like every other API key, asks
// for its own address where it has one, is classed by its real model, and is
// priced only where the vendor publishes a price.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ACCOUNT_PROVIDERS, type ApiKeyAccountProvider, keylessAccount, planTerms } from "../shared/provider-accounts.ts";
import { accountSetup } from "./provider-accounts.ts";
import { gcloudTokenCache, GCLOUD_SIGNED_OUT } from "./drivers/gcloud-token.ts";
import { listPriceFor, LIST_PRICES } from "./model-prices.ts";
import { createModelLevels } from "./model-levels/index.ts";

const ADDED = ["deepseek", "together", "fireworks", "groq", "cerebras", "bedrock", "azureOpenai", "vertexAi", "abliteration"];
const byId = (id: string) => ACCOUNT_PROVIDERS.find((provider) => provider.id === id) as ApiKeyAccountProvider;

describe("the added providers", () => {
  it("are pay-per-use OpenAI-compatible accounts, each with its own key variable", () => {
    const envVars = new Set(ACCOUNT_PROVIDERS.flatMap((provider) => provider.kind === "apiKey" ? [provider.envVar] : []));
    expect(envVars.size).toBe(ACCOUNT_PROVIDERS.filter((provider) => provider.kind === "apiKey").length);
    for (const id of ADDED) {
      const provider = byId(id);
      expect(provider, id).toMatchObject({ kind: "apiKey", billing: "payPerUse", driver: "openai-compat" });
      expect(provider.config.apiKeyEnv, id).toBe(provider.envVar);
      expect(planTerms(provider), id).toEqual({ kind: "perToken" });
      expect(provider.keyUrl, id).toMatch(/^https:\/\//);
    }
  });

  it("keeps the paid Groq and Cerebras tiers apart from the free ones on the same endpoint", () => {
    expect(byId("groq").config.url).toBe(byId("groqFree").config.url);
    expect(byId("groq").envVar).not.toBe(byId("groqFree").envVar);
    expect(byId("cerebras").config.url).toBe(byId("cerebrasFree").config.url);
    expect(byId("cerebras").billing).not.toBe(byId("cerebrasFree").billing);
  });

  it("stores no key for Vertex AI, which borrows the computer's gcloud sign-in", () => {
    expect(byId("vertexAi")).toMatchObject({ keyless: true, config: { auth: "gcloud", key: "gcloud" } });
    expect(keylessAccount("vertexAi")).toBe(true);
  });
});

describe("account setup: the address and model a provider asks for", () => {
  it("needs an Azure resource address and a deployment name", () => {
    const azure = byId("azureOpenai");
    expect(() => accountSetup(azure, {})).toThrow(/address/);
    expect(() => accountSetup(azure, { url: "https://evil.example.com/openai/v1", model: "m" })).toThrow(/your-resource\.openai\.azure\.com/);
    expect(() => accountSetup(azure, { url: "https://example.openai.azure.com/openai/v1" })).toThrow(/deployment/);
    expect(accountSetup(azure, { url: "https://example.openai.azure.com/openai/v1/", model: "gpt-5.4-mini" }))
      .toEqual({ url: "https://example.openai.azure.com/openai/v1", model: "gpt-5.4-mini" });
  });

  it("takes the Bedrock Region from the address and keeps the default model", () => {
    const bedrock = byId("bedrock");
    expect(accountSetup(bedrock, { url: "https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1" })).toEqual({ url: "https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1" });
    expect(() => accountSetup(bedrock, { url: "https://bedrock-mantle.eu-west-1.api.aws/v1" })).toThrow();
  });

  it("accepts a Vertex project address, global or regional", () => {
    const vertex = byId("vertexAi");
    expect(accountSetup(vertex, { url: "https://aiplatform.googleapis.com/v1/projects/chibitek-ai/locations/global/endpoints/openapi" }).url).toContain("chibitek-ai");
    expect(accountSetup(vertex, { url: "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/p-1/locations/us-central1/endpoints/openapi" }).url).toContain("p-1");
    expect(() => accountSetup(vertex, { url: "https://aiplatform.googleapis.com/v1/publishers/google" })).toThrow();
  });

  it("refuses an address or model for a provider with a fixed one", () => {
    expect(() => accountSetup(byId("deepseek"), { url: "https://api.deepseek.com" })).toThrow(/fixed address/);
    expect(() => accountSetup(byId("deepseek"), { model: "deepseek-v4-pro" })).toThrow(/engine settings/);
    expect(accountSetup(byId("deepseek"), {})).toEqual({});
    expect(() => accountSetup(byId("abliteration"), { url: "https://api.abliteration.ai/v1" })).toThrow(/fixed address/);
    expect(accountSetup(byId("abliteration"), {})).toEqual({});
  });
});

describe("the gcloud token Vertex AI uses", () => {
  it("asks gcloud once, keeps the token 45 minutes, then asks again", async () => {
    let clock = 0;
    let calls = 0;
    const token = gcloudTokenCache(async () => `t${++calls}`, () => clock);
    expect(await Promise.all([token(), token()])).toEqual(["t1", "t1"]);
    clock = 44 * 60_000;
    expect(await token()).toBe("t1");
    clock = 46 * 60_000;
    expect(await token()).toBe("t2");
  });

  it("says how to sign in when gcloud is missing or signed out, and tries again next time", async () => {
    let fail = true;
    const token = gcloudTokenCache(async () => { if (fail) throw new Error(GCLOUD_SIGNED_OUT); return "ok"; });
    await expect(token()).rejects.toThrow(/gcloud auth login/);
    fail = false;
    expect(await token()).toBe("ok");
  });
});

describe("classes and prices", () => {
  const levels = createModelLevels({ dataDir: mkdtempSync(join(tmpdir(), "more-providers-")), fetch: async () => { throw new Error("offline"); }, apiKey: () => undefined, log: () => {} });

  it("classes each default model by the model it really runs", () => {
    expect(levels.classOf("openai-compat", "deepseek-flash")).toEqual(levels.classOf("opencode", "deepseek-v4.1-flash"));
    expect(levels.classOf("openai-compat", "deepseek-v4-pro")).toEqual(levels.classOf("opencode", "deepseek-v4-pro"));
    for (const model of ["accounts/fireworks/models/gpt-oss-120b", "openai.gpt-oss-120b-1:0"]) {
      expect(levels.classOf("openai-compat", model), model).toEqual(levels.classOf("openai-compat", "gpt-oss-120b"));
    }
    expect(levels.classOf("openai-compat", "google/gemini-3.8-flash")).toEqual(levels.classOf("opencode", "gemini-3.8-flash"));
  });

  it("prices DeepSeek at its published peak rate, with the source page", () => {
    expect(listPriceFor("deepseek-flash")).toMatchObject({ inputPerMillion: 0.3, outputPerMillion: 1.2 });
    expect(listPriceFor("deepseek-v4-pro")).toMatchObject({ inputPerMillion: 1.32, outputPerMillion: 3.96 });
    expect(LIST_PRICES["deepseek-flash"]).toMatchObject({ source: "https://api-docs.deepseek.com/quick_start/pricing", asOf: "2026-11-22" });
  });
});
