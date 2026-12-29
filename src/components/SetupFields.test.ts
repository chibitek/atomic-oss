// The extra boxes on an add form: an address in the provider's own shape and
// a model or deployment name, with an example to copy.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCOUNT_PROVIDERS, type ApiKeyAccountProvider } from "../../shared/provider-accounts";
import { KeylessForm } from "./KeylessForm";
import { SetupFields, setupBody, setupReady } from "./SetupFields";

const ask = (id: string) => (ACCOUNT_PROVIDERS.find((provider) => provider.id === id) as ApiKeyAccountProvider).setup;

describe("SetupFields", () => {
  it("shows the address and deployment boxes with examples, and nothing for a provider that needs neither", () => {
    const html = renderToStaticMarkup(createElement(SetupFields, { ask: ask("azureOpenai"), value: { url: "", model: "" }, onChange: () => {}, disabled: false }));
    expect(html).toContain("your-resource.openai.azure.com/openai/v1");
    expect(html).toContain("deployment");
    expect(renderToStaticMarkup(createElement(SetupFields, { ask: undefined, value: { url: "", model: "" }, onChange: () => {}, disabled: false }))).toBe("");
  });

  it("flags an address in the wrong shape", () => {
    const html = renderToStaticMarkup(createElement(SetupFields, { ask: ask("bedrock"), value: { url: "https://example.com", model: "" }, onChange: () => {}, disabled: false }));
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("doesn&#x27;t match");
  });

  it("is ready only when every box it asks for is filled in the right shape", () => {
    expect(setupReady(ask("azureOpenai"), { url: "https://example.openai.azure.com/openai/v1", model: "" })).toBe(false);
    expect(setupReady(ask("azureOpenai"), { url: "https://example.openai.azure.com/openai/v1/", model: "dep" })).toBe(true);
    expect(setupReady(undefined, { url: "", model: "" })).toBe(true);
    expect(setupBody(ask("bedrock"), { url: " https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1/ ", model: "" }))
      .toEqual({ url: "https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1" });
  });

  it("explains Vertex AI's gcloud sign-in instead of the free-tier privacy warning", () => {
    const vertex = ACCOUNT_PROVIDERS.find((provider) => provider.id === "vertexAi") as ApiKeyAccountProvider;
    const html = renderToStaticMarkup(createElement(KeylessForm, { provider: vertex, onDone: async () => {}, onCancel: () => {} }));
    expect(html).toContain("gcloud auth login");
    expect(html).not.toContain("may be stored");
    expect(html).not.toContain('type="checkbox"');
  });
});
