import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { FRONTIER_SWIFT_PATH, renderFrontierSwift } from "../scripts/gen-frontier-defaults.ts";
import { STATIC_GROK_MODELS } from "../server/drivers/acp/grok.ts";
import { STATIC_CLAUDE_MODELS as CLAUDE_MODELS } from "../server/drivers/claude.ts";
import {
  FRONTIER_DEFAULT_EFFORT, FRONTIER_MODEL_DEFAULTS, frontierModelDefault, frontierRegistryProblems, IMAGES_VERIFIED_ON, modelCanReadImages,
  pickFrontierModel,
} from "./frontier-model-defaults.ts";
import { SUBSCRIPTION_PROVIDERS } from "./subscription-bots.ts";

/** The grok driver's levels (server/drivers/acp/grok.ts). */
const GROK_EFFORT_LEVELS = ["low", "medium", "high"];
const ALL_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

describe("frontier model-default registry", () => {
  it("is well formed: one entry per provider, https sources, no em dash", () => {
    expect(frontierRegistryProblems()).toEqual([]);
    expect(FRONTIER_DEFAULT_EFFORT).toBe("medium");
  });

  it("covers every single-vendor subscription provider", () => {
    // Nous Research has no verified flagship id yet: its bot takes the best
    // graded Hermes model its account offers (server/subscription-bots.ts).
    const providers = SUBSCRIPTION_PROVIDERS.map((provider) => provider.id).filter((id) => id !== "cursor" && id !== "nous");
    expect(FRONTIER_MODEL_DEFAULTS.map((entry) => entry.provider).sort()).toEqual([...providers].sort());
  });

  it("starts the Claude bot on Anthropic's top Opus at medium effort", () => {
    expect(frontierModelDefault("claude")).toMatchObject({ model: "claude-opus-5-5", effort: "medium" });
    expect(CLAUDE_MODELS.options.map((option) => option.id)).toContain("claude-opus-5-5");
    expect(pickFrontierModel({
      provider: "claude", driverKind: "claudeAgent", offered: CLAUDE_MODELS.options.map((option) => option.id), effortLevels: ALL_EFFORTS,
    })).toEqual({ model: "claude-opus-5-5", effort: "medium" });
  });

  it("uses medium for every provider that has a medium level", () => {
    for (const entry of FRONTIER_MODEL_DEFAULTS) {
      if (entry.model && entry.provider !== "kimi") expect(entry.effort, entry.provider).toBe("medium");
    }
    expect(STATIC_GROK_MODELS.options.map((option) => option.id)).toContain("grok-4.7");
    expect(pickFrontierModel({ provider: "grok", driverKind: "grokAgent", offered: ["grok-4.7"], effortLevels: GROK_EFFORT_LEVELS }))
      .toEqual({ model: "grok-4.7", effort: "medium" });
  });

  it("falls back in order, then gives up so the old choice stays", () => {
    expect(pickFrontierModel({ provider: "chatgpt", driverKind: "codex", offered: ["gpt-6-sol", "gpt-6.1-sol"], effortLevels: ALL_EFFORTS }))
      .toEqual({ model: "gpt-6.1-sol", effort: "medium" });
    expect(pickFrontierModel({ provider: "chatgpt", driverKind: "codex", offered: ["gpt-5.6-sol"], effortLevels: ALL_EFFORTS })).toBeUndefined();
    expect(pickFrontierModel({ provider: "qwen", driverKind: "qwenAgent", offered: ["qwen3.7-plus"] })).toBeUndefined();
    expect(pickFrontierModel({ provider: "cursor", driverKind: "cursorAgent", offered: ["claude-opus-5-5"] })).toBeUndefined();
  });

  it("leaves effort off when the engine has no medium, and uses engine-specific ids", () => {
    expect(pickFrontierModel({ provider: "claude", driverKind: "claudeAgent", offered: ["claude-opus-5-5"] })).toEqual({ model: "claude-opus-5-5" });
    expect(pickFrontierModel({ provider: "gemini", driverKind: "antigravityAgent", offered: ["gemini-3.8-flash-high", "gemini-3.8-flash-medium"], effortLevels: ALL_EFFORTS }))
      .toEqual({ model: "gemini-3.8-flash-medium" });
    expect(pickFrontierModel({ provider: "kimi", driverKind: "kimiAgent", offered: ["kimi-code/k3"], effortLevels: ALL_EFFORTS })).toEqual({ model: "kimi-code/k3" });
  });

  it("records what each provider allows on iOS, with sources", () => {
    const policy = Object.fromEntries(FRONTIER_MODEL_DEFAULTS.map((entry) => [entry.provider, entry.ios.directSignIn]));
    expect(policy).toEqual({
      claude: "notAllowed", chatgpt: "approvalRequired", gemini: "notAllowed", grok: "partnersOnly", kimi: "allowedViaKey", qwen: "allowedViaKey",
      meta: "notAllowed", mistral: "notAllowed", minimax: "allowedViaKey", zai: "partnersOnly",
    });
  });

  it("says whether each flagship reads images, with a cited page", () => {
    const flags = Object.fromEntries(FRONTIER_MODEL_DEFAULTS.map((entry) => [entry.provider, entry.canReadImages]));
    expect(flags).toEqual({ claude: true, chatgpt: true, gemini: true, grok: true, kimi: true, qwen: null, meta: true,
      mistral: true, minimax: false, zai: false });
    for (const entry of FRONTIER_MODEL_DEFAULTS) {
      if (entry.canReadImages !== null) expect(entry.imageSources.length, entry.provider).toBeGreaterThan(0);
    }
    expect(IMAGES_VERIFIED_ON).toBe("2026-10-13");
  });

  it("answers can-read-images by API id and engine-specific id, and not for models it does not list", () => {
    expect(modelCanReadImages("claude-opus-5-5")).toBe(true);
    expect(modelCanReadImages("Gemini-3.8-Flash-Medium")).toBe(true);
    expect(modelCanReadImages("claude-sonnet-5")).toBeUndefined();
    expect(modelCanReadImages("claude-opus-5")).toBeUndefined();
    expect(modelCanReadImages(undefined)).toBeUndefined();
  });

  it("refuses a flag without a source, and a flag on a provider with no flagship", () => {
    const claude = frontierModelDefault("claude")!;
    const qwen = frontierModelDefault("qwen")!;
    expect(frontierRegistryProblems([{ ...claude, imageSources: [] }])).toEqual(["claude: canReadImages needs https sources"]);
    expect(frontierRegistryProblems([{ ...qwen, canReadImages: true, imageSources: ["https://example.com/x"] }]))
      .toEqual(["qwen: canReadImages must be set exactly when there is a model"]);
  });

  it("matches the generated iOS copy (run pnpm gen:frontier-defaults)", () => {
    expect(readFileSync(FRONTIER_SWIFT_PATH, "utf8")).toBe(renderFrontierSwift());
  });
});
