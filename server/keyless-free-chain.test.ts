// Pollinations, the provider with no key or sign-up: free, classed by its
// real model (gpt-oss-20b, Añejo), and last in the free chain.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ACCOUNT_PROVIDERS, keylessAccount, planTerms } from "../shared/provider-accounts.ts";
import { PHONE_API_PROVIDERS } from "../shared/phone-providers.ts";
import { resolveLadder } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { createModelLevels } from "./model-levels/index.ts";

const free = (instanceId: string, keyless = false): EngineCandidate => ({
  instanceId, driverKind: "openai-compat", displayName: instanceId, billing: "free", ...(keyless ? { keyless: true } : {}),
  snapshot: { state: "available", authenticated: true },
  models: { default: `${instanceId}-m`, options: [{ id: `${instanceId}-m`, label: "m" }] }, capabilities: { agentsMcp: true },
});
const context = (candidates: EngineCandidate[]) => ({ candidates, needsDelegation: false, includeFree: true });
const stored = { instanceId: "", model: "" };

describe("Pollinations", () => {
  const pollinations = ACCOUNT_PROVIDERS.find((provider) => provider.id === "pollinationsFree")!;

  it("is a free account with a fixed placeholder, not a secret, and no phone setup", () => {
    expect(pollinations).toMatchObject({ kind: "apiKey", billing: "free", keyless: true, config: { key: "anonymous", model: "openai-fast" } });
    expect(planTerms(pollinations)).toEqual({ kind: "free" });
    expect(keylessAccount("pollinationsFree")).toBe(true);
    expect(keylessAccount("groqFree")).toBe(false);
    expect(JSON.stringify(PHONE_API_PROVIDERS)).not.toContain("pollinations");
  });

  it("is classed as gpt-oss-20b, the lowest class", () => {
    const levels = createModelLevels({ dataDir: mkdtempSync(join(tmpdir(), "keyless-")), fetch: async () => { throw new Error("offline"); }, apiKey: () => undefined, log: () => {} });
    expect(levels.classOf("openai-compat", "openai-fast")).toMatchObject({ modelClass: "Añejo" });
  });

  it("comes after every other free model, whatever order the accounts were added in", () => {
    const choice = resolveLadder([], stored, context([free("pollinations", true), free("groq"), free("cerebras")])).choice;
    expect(choice?.selection.instanceId).toBe("groq");
    expect(resolveLadder([], stored, context([free("pollinations", true)])).choice).toMatchObject({ band: "free", selection: { instanceId: "pollinations" } });
  });

  // Regression (0.1.208 gate): the catalog now lists generic OpenAI-compatible
  // runs (gpt-oss-120b, deepseek-flash). A class ladder naming one of them
  // must not capture a free account that serves only its own model.
  it("a rung naming a model a free account does not serve leaves it on its own model", () => {
    const ladder = [{ engine: "openai-compat", model: "openai/gpt-oss-120b" }];
    expect(resolveLadder(ladder, stored, context([free("groq")])).choice).toMatchObject({ band: "free", selection: { instanceId: "groq", model: "groq-m" } });
  });
});
