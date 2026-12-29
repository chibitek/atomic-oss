import { describe, expect, it } from "vitest";
import { ACCOUNT_PROVIDERS } from "./provider-accounts.ts";
import { modelPrivacy, PROVIDER_PRIVACY, providerPrivacy, providersMissingPrivacy } from "./model-privacy.ts";

describe("model privacy labels", () => {
  it("gives every provider account a label", () => {
    expect(providersMissingPrivacy()).toEqual([]);
    expect(Object.keys(PROVIDER_PRIVACY).sort()).toEqual(ACCOUNT_PROVIDERS.map((provider) => provider.id).sort());
  });

  it("cites a provider page and a read date for every reviewed label", () => {
    for (const [id, entry] of Object.entries(PROVIDER_PRIVACY)) {
      if (entry.level === "unreviewed") {
        expect(entry.source, id).toBeUndefined();
        continue;
      }
      expect(entry.source, id).toMatch(/^https:\/\//);
      expect(entry.checked, id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.note.length, id).toBeGreaterThan(20);
    }
  });

  it("never claims hardware proof or local from the static table", () => {
    const levels = new Set(Object.values(PROVIDER_PRIVACY).map((entry) => entry.level as string));
    expect(levels.has("hardwareProven")).toBe(false);
    expect(levels.has("local")).toBe(false);
  });

  it("keeps free tiers and consumer plans that may train off the no-training labels", () => {
    for (const id of ["googleAiStudioFree", "nvidiaFree", "pollinationsFree", "openrouterFree", "claude", "codex", "deepseek"]) {
      expect(providerPrivacy(id), id).toBe("mayTrain");
    }
  });

  it("treats unknown providers as unreviewed", () => {
    expect(providerPrivacy("tinfoil")).toBe("unreviewed");
    expect(providerPrivacy(undefined)).toBe("unreviewed");
    expect(providerPrivacy("__proto__")).toBe("unreviewed");
  });

  it("labels a model by where it runs, then by account, then by sign-in", () => {
    // A local model server row on any engine.
    expect(modelPrivacy({ driverKind: "claudeAgent" }, { id: "ollama::qwen3:8b" })).toBe("local");
    expect(modelPrivacy({ driverKind: "openai-compat", providerAccount: { provider: "openai" } }, { id: "lmstudio::gemma" })).toBe("local");
    // A provider account follows its provider: the Anthropic API runs the Claude engine under the commercial terms.
    expect(modelPrivacy({ driverKind: "claudeAgent", providerAccount: { provider: "anthropic" } }, { id: "claude-opus" })).toBe("contract");
    // A sign-in engine with no account takes its subscription's label.
    expect(modelPrivacy({ driverKind: "claudeAgent" }, { id: "claude-opus" })).toBe("mayTrain");
    expect(modelPrivacy({ driverKind: "codex" })).toBe("mayTrain");
    // A custom endpoint nobody has reviewed is unknown, never safe.
    expect(modelPrivacy({ driverKind: "openai-compat" }, { id: "my-model" })).toBe("unreviewed");
    expect(modelPrivacy({ driverKind: "openai-compat", providerAccount: { provider: "removed-provider" } })).toBe("unreviewed");
  });

  it("does not let a model id that only looks local claim local", () => {
    expect(modelPrivacy({ driverKind: "openai-compat", providerAccount: { provider: "deepseek" } }, { id: "remote::ollama" })).toBe("mayTrain");
  });
});
