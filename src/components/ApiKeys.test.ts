import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreProvider } from "@/state/store";
import * as store from "@/state/store";
import { accountProvider } from "../../shared/provider-accounts";
import { ApiKeyRow, OpenAiCompatUrl, PROVIDER_KEY_SECTIONS, ProviderKeyRows } from "./ApiKeys";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const render = (element: React.ReactElement) => {
  vi.stubGlobal("window", {});
  return renderToStaticMarkup(createElement(StoreProvider, null, element));
};

describe("provider key rows", () => {
  it("describes a stored key as configured without claiming an authenticated connection", () => {
    vi.spyOn(store, "useStore").mockReturnValue({
      state: { ...store.initialState, config: {
        ...store.initialState.config, openaiCompat: { configured: true, url: "https://openrouter.ai/api/v1" },
      } as store.ConfigStatus },
      dispatch: vi.fn(),
      flushBotPatches: vi.fn(),
      refreshInstances: vi.fn(),
      refreshModels: vi.fn(),
    });
    const html = render(createElement(ApiKeyRow, { section: "openaiCompat", testProvider: "openaiCompat" }));
    expect(html).toContain("Configured");
    expect(html).not.toContain("Connected");
    expect(html).not.toContain("authenticated");
    expect(html).toContain(">Test<");
    expect(html).toContain('value=""');
  });

  it("renders the provider rows write-only, with the provider's own console linked", () => {
    const anthropic = render(createElement(ApiKeyRow, { section: "anthropic", testProvider: "anthropic" }));
    expect(anthropic).toContain("Anthropic API key");
    expect(anthropic).toContain('type="password"');
    expect(anthropic).toContain("sk-ant-…");
    // The console link and the description live in the help popover.
    expect(anthropic).toContain('aria-label="About Anthropic API key"');
    expect(anthropic).not.toContain("Connected");
    // Nothing to test until a key is typed or saved.
    expect(anthropic).not.toContain(">Test<");

    const openai = render(createElement(ApiKeyRow, { section: "openaiCompat", testProvider: "openaiCompat" }));
    expect(openai).toContain("OpenAI-compatible API key");
    expect(openai).toContain("sk-or-v1-…");

    expect(render(createElement(ApiKeyRow, { section: "xai", testProvider: "xai" }))).toContain("xAI API key");

    const ollama = render(createElement(ApiKeyRow, { section: "ollamaCloud", testProvider: "ollamaCloud" }));
    expect(ollama).toContain("Ollama Cloud API key");
    expect(ollama).toContain('type="password"');
    expect(ollama).toContain('placeholder="Paste an Ollama API key"');
    expect(ollama).toContain('aria-label="About Ollama Cloud API key"');
    expect(ollama).not.toContain(">Test<");
  });

  it("offers the base URL as a setting next to the key", () => {
    const html = render(createElement(OpenAiCompatUrl));
    expect(html).toContain("OpenAI-compatible base URL");
    expect(html).toContain('placeholder="https://api.openai.com/v1"');
    expect(html).toContain("api.openai.com/v1");
  });

  it("shows only pay-per-use keys on the API keys tab and plan keys under Subscriptions", () => {
    expect(PROVIDER_KEY_SECTIONS.filter((row) => row.billing === "payPerUse").map((row) => row.section))
      .toEqual(["anthropic", "openaiCompat", "xai", "mistral"]);
    expect(PROVIDER_KEY_SECTIONS.filter((row) => row.billing === "subscription").map((row) => row.section))
      .toEqual(["ollamaCloud", "opencodeGo"]);
    for (const row of PROVIDER_KEY_SECTIONS) {
      const provider = accountProvider(row.section);
      if (provider) expect(provider.billing).toBe(row.billing);
    }

    const keys = render(createElement(ProviderKeyRows, { billing: "payPerUse" }));
    for (const label of ["Anthropic API key", "OpenAI-compatible API key", "OpenAI-compatible base URL", "xAI API key", "Mistral API key"]) expect(keys).toContain(label);
    expect(keys.match(/Billed per use by the provider/g)).toHaveLength(4);
    expect(keys).not.toContain("Ollama");
    expect(keys).not.toContain("OpenCode");
    expect(keys).not.toContain("Subscription");

    const plans = render(createElement(ProviderKeyRows, { billing: "subscription" }));
    expect(plans).toContain("Ollama Cloud API key");
    expect(plans).toContain("OpenCode API key");
    expect(plans.match(/Subscription · uses your plan key/g)).toHaveLength(1);
    expect(plans).toContain("Subscription · monthly credit included, unused credit is lost at month end, then billed per use");
    expect(plans).toContain("Flat monthly plan from OpenCode.");
    expect(plans).not.toContain("Billed per use");
    expect(plans).not.toContain("Anthropic");
  });
});
