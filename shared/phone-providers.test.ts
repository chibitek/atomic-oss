import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ACCOUNT_PROVIDERS } from "./provider-accounts.ts";
import { PHONE_API_PROVIDERS, PHONE_SUBSCRIPTIONS } from "./phone-providers.ts";

it("ships the desktop API account inventory on phone without generated drift", () => {
  expect(PHONE_API_PROVIDERS.map(p => p.id)).toEqual(ACCOUNT_PROVIDERS.filter(p => p.kind === "apiKey" && p.billing !== "free" && !p.deviceSignIn && !p.setup?.url && !p.keyless).map(p => p.id));
  const generated = JSON.parse(readFileSync(new URL("../ios/Sources/CompanionCore/Resources/phone-providers.json", import.meta.url), "utf8"));
  expect(generated).toEqual(JSON.parse(JSON.stringify({ providers: PHONE_API_PROVIDERS, subscriptions: PHONE_SUBSCRIPTIONS })));
  for (const provider of PHONE_API_PROVIDERS) {
    const url = new URL(provider.baseURL);
    expect(url.protocol).toBe("https:");
    expect(url.username + url.password + url.search + url.hash).toBe("");
  }
  expect(PHONE_API_PROVIDERS.find(p => p.id === "meta")?.model).toBe("muse-wonder-1.0");
  expect(PHONE_SUBSCRIPTIONS.find(p => p.id === "meta")?.apiProviderID).toBeUndefined();
});

it("opens provider account or plan pages rather than generic documentation", () => {
  const links = Object.fromEntries(PHONE_API_PROVIDERS.map(p => [p.id, p.keyURL]));
  expect(links).toMatchObject({
    opencodeGo: "https://opencode.ai/go",
    anthropic: "https://platform.claude.com/settings/keys",
    perplexity: "https://console.perplexity.ai/project/keys",
    qwenCodingPlan: "https://modelstudio.console.alibabacloud.com/ap-southeast-1/subscription/coding-plan",
  });
  for (const link of [...Object.values(links), ...PHONE_SUBSCRIPTIONS.flatMap(p => p.plansURL ? [p.plansURL] : [])]) {
    expect(new URL(link).protocol).toBe("https:");
  }
});
