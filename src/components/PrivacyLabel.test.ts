import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { InstanceInfo } from "@/state/store";
import { PrivacyLabel, activeModelPrivacy, privacyTooltipLine } from "./PrivacyLabel";

const engine = (driverKind: string, options: { id: string; custom?: boolean }[], providerAccount?: { provider: string }) =>
  ({ driverKind, providerAccount, models: { options } }) as unknown as InstanceInfo;

describe("PrivacyLabel", () => {
  it("shows the provider's label with the plain explanation on hover", () => {
    const html = renderToStaticMarkup(createElement(PrivacyLabel, { providerId: "anthropic" }));
    expect(html).toContain('data-provider-privacy="contract"');
    expect(html).toContain("No training (contract)");
    expect(html).toContain("still sees them");
  });

  it("marks free tiers that may train and unknown providers plainly", () => {
    expect(renderToStaticMarkup(createElement(PrivacyLabel, { providerId: "googleAiStudioFree" }))).toContain("May train on data");
    expect(renderToStaticMarkup(createElement(PrivacyLabel, { providerId: "kimi" }))).toContain("Not reviewed");
  });

  it("puts the chosen model's label in the picker tooltip", () => {
    const claude = engine("claudeAgent", [{ id: "claude-opus" }, { id: "ollama::qwen3:8b", custom: true }]);
    expect(activeModelPrivacy(claude, "ollama::qwen3:8b")).toBe("local");
    expect(privacyTooltipLine(claude, "ollama::qwen3:8b")).toBe("Data: Local");
    expect(privacyTooltipLine(claude, "claude-opus")).toBe("Data: May train on data");
    expect(privacyTooltipLine(engine("openai-compat", [], { provider: "bedrock" }), "openai.gpt-oss-120b-1:0")).toBe("Data: No training (contract)");
  });
});
