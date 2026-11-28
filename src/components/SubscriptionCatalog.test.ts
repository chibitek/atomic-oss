import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";
import en from "@/locales/en.json";
import { SETTINGS_GROUPS } from "@/lib/settings-map";
import { ACCOUNT_PROVIDERS, accountProvider } from "../../shared/provider-accounts";
import { SUBSCRIPTION_CATALOG } from "../../shared/subscription-catalog";
import { SUBSCRIPTION_PROVIDERS } from "../../shared/subscription-bots";
import { AddAccountForm, type ProviderRow } from "./ProviderAccounts";
import { SubscriptionCards } from "./SubscriptionCatalog";
import { EnginesSettings } from "./EnginesSettings";
import { NotTheAiNote } from "./AccountsSettings";
import { NameAccountsNotice } from "./NameAccountsNotice";

const fixture = vi.hoisted(() => ({ instances: [] as InstanceInfo[], bots: [] as Bot[], config: null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: fixture, dispatch: () => {}, refreshInstances: async () => {} }),
}));
afterEach(() => vi.unstubAllGlobals());

const strings = en as Record<string, string>;

/** The /api/provider-accounts listing as the server builds it, with accounts. */
function listing(accounts: Record<string, ProviderRow["accounts"]> = {}): ProviderRow[] {
  return ACCOUNT_PROVIDERS.map((provider) => ({
    id: provider.id, kind: provider.kind, label: provider.label, billing: provider.billing, driver: provider.driver,
    ...(provider.kind === "apiKey" ? { keyUrl: provider.keyUrl } : {}), accounts: accounts[provider.id] ?? [],
  }));
}

function cards(providers: ProviderRow[] | null, instances: InstanceInfo[] = []): string {
  vi.stubGlobal("window", {});
  vi.stubGlobal("navigator", { userAgent: "Mac" });
  fixture.instances = instances;
  return renderToStaticMarkup(createElement(SubscriptionCards, { providers, instances, onChanged: async () => {} }));
}

/** One card's markup, from its opening tag to the next card. */
function card(html: string, id: string): string {
  const start = html.indexOf(`data-subscription="${id}"`);
  expect(start, id).toBeGreaterThan(-1);
  const next = html.indexOf("data-subscription=\"", start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

describe("Settings > AI & accounts > Subscriptions", () => {
  it("is the first tab of AI & accounts, and the subscription cards come before the engine details", () => {
    const ai = SETTINGS_GROUPS.find((group) => group.id === "ai")!;
    expect(ai.tabs[0]!.id).toBe("engines");
    expect(ai.tabs[0]!.labelKey).toBe("settings.aiProviders.subscriptions");
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Mac" });
    fixture.instances = [];
    const html = renderToStaticMarkup(createElement(EnginesSettings));
    expect(html.indexOf("data-subscription-catalog")).toBeGreaterThan(-1);
    expect(html.indexOf("data-subscription-catalog")).toBeLessThan(html.indexOf("data-engine-details"));
    expect(html.indexOf(">Subscriptions<")).toBeLessThan(html.indexOf(">Engines on this computer<"));
  });

  it("shows a card for every AI subscription, each with a plan line, and Sign in where a sign-in exists", () => {
    const html = cards(listing());
    for (const name of ["Claude", "ChatGPT", "Google Gemini", "Grok", "Microsoft Copilot", "GitHub Copilot", "Meta Muse Code", "Cursor",
      "Kimi", "Qwen", "OpenCode Go", "Ollama Cloud", "Factory Droid", "Mistral Vibe", "Perplexity", "MiniMax M Plan", "Z.ai GLM Coding Plan"]) {
      expect(html).toContain(`>${name}<`);
    }
    for (const entry of SUBSCRIPTION_CATALOG) {
      expect(strings[`subscriptions.plans.${entry.id}`], entry.id).toBeTruthy();
      const markup = card(html, entry.id);
      if (entry.signIn.kind === "account") {
        expect(accountProvider(entry.signIn.provider), entry.id).toBeDefined();
        expect(markup, entry.id).toContain(">Sign in<");
      }
      if (entry.signIn.kind === "unavailable") {
        expect(strings[`subscriptions.unavailable.${entry.id}`], entry.id).toBeTruthy();
        expect(markup).toContain("Not available yet");
        expect(markup).not.toContain(">Sign in<");
      }
    }
    expect(card(html, "ollama")).toContain("Team");
    // Only the plans no company lets another app use stay unavailable.
    expect(SUBSCRIPTION_CATALOG.filter((entry) => entry.signIn.kind === "unavailable").map((entry) => entry.id))
      .toEqual(["microsoftCopilot", "perplexity"]);
    expect(card(html, "perplexity")).toContain("include no API credits");
  });

  it("covers every provider that gets a subscription bot", () => {
    // Qwen Code and Hermes run on whatever their CLIs are set up with; the
    // Qwen, Nous and Z.ai plans a person pays for are keys, which are those
    // cards. A Hermes the person set up on Nous Portal or the GLM Coding
    // Plan still gets its bot, but setup never installs Hermes.
    const covered = new Set(SUBSCRIPTION_CATALOG.flatMap((entry) => entry.signIn.kind === "account"
      ? [accountProvider(entry.signIn.provider)!.driver] : entry.signIn.kind === "engine" ? [entry.signIn.driver] : []));
    for (const provider of SUBSCRIPTION_PROVIDERS.filter((candidate) => !["qwen", "nous", "zai"].includes(candidate.id))) {
      expect(provider.drivers.some((driver) => covered.has(driver)), provider.id).toBe(true);
    }
  });

  it("says plainly that Microsoft Copilot and Perplexity have no sign-in for other apps, and never asks for a key there", () => {
    const html = cards(listing());
    expect(card(html, "microsoftCopilot")).toContain("Microsoft does not let other apps use Copilot Pro or Microsoft 365 Copilot.");
    for (const id of ["meta", "microsoftCopilot", "githubCopilot", "perplexity", "mistral", "minimax"]) {
      expect(card(html, id), id).not.toContain("<input");
      expect(card(html, id), id).not.toMatch(/API key<|Paste/);
    }
  });

  it("lists several accounts per provider, each tagged Company or Personal, and offers another", () => {
    const html = cards(listing({
      gemini: [
        { instanceId: "antigravity", displayName: "work@example.invalid", removable: false, signedIn: true, owner: "company" },
        { instanceId: "gemini-2", displayName: "My Google", removable: true, signedIn: false, owner: "personal" },
      ],
    }), [{
      instanceId: "gemini-2", driverKind: "antigravityAgent", displayName: "My Google",
      snapshot: { state: "available", authenticated: false }, models: { default: "m", options: [] },
      authentication: { method: "browser" },
    }]);
    const gemini = card(html, "gemini");
    expect(gemini).toContain("work@example.invalid");
    expect(gemini).toContain("My Google");
    expect(gemini).toContain(">Company<");
    expect(gemini).toContain(">Personal<");
    expect(gemini).toContain("Add another account");
    // The signed-out Google account signs in inside Atomic, not with a command.
    expect(gemini).toContain('data-account-sign-in-button="gemini-2"');
  });

  it("asks Company or Personal for every new account, and keeps keys in a password field", () => {
    vi.stubGlobal("window", {});
    const gemini = listing().find((row) => row.id === "gemini")!;
    const form = renderToStaticMarkup(createElement(AddAccountForm, { provider: gemini, onDone: async () => {}, onCancel: () => {} }));
    expect(form).toContain('role="radiogroup"');
    expect(form).toContain('data-owner="company"');
    expect(form).toContain('data-owner="personal"');
    expect(form).toMatch(/data-owner="company"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-owner="company"/);
    expect(form).not.toContain('type="password"');

    const ollama = listing().find((row) => row.id === "ollamaCloud")!;
    const keyed = renderToStaticMarkup(createElement(AddAccountForm, { provider: ollama, onDone: async () => {}, onCancel: () => {} }));
    expect(keyed).toContain('type="password"');
    expect(keyed).not.toMatch(/<input[^>]*type="text"[^>]*placeholder="Paste the key"/);
  });

  it("never shows a saved key, only whether one is saved", () => {
    const secret = `ollama-secret-${"x".repeat(20)}`;
    const html = cards(listing({
      ollamaCloud: [{ instanceId: "ollamaCloud-2", displayName: "Office", removable: true, signedIn: null, keyConfigured: true }],
    }));
    expect(card(html, "ollama")).toContain("Key saved");
    expect(html).not.toContain(secret);
    expect(html).not.toMatch(/<input[^>]*value="[^"]+"[^>]*type="password"/);
  });

  it("reaches Google for the AI and for Gmail, Calendar and Drive, both with plain words that tell them apart", () => {
    const html = cards(listing());
    const gemini = card(html, "gemini");
    expect(gemini).toContain(">Sign in<");
    expect(gemini).toContain("personal Google account or your company&#x27;s Google Workspace account");
    expect(gemini).toContain('data-data-access="google"');
    expect(gemini).toContain("Open Google &amp; Microsoft");
    expect(card(html, "microsoftCopilot")).toContain('data-data-access="microsoft"');
    vi.stubGlobal("window", {});
    const back = renderToStaticMarkup(createElement(NotTheAiNote));
    expect(back).toContain("To use Gemini or another AI plan, sign in under Subscriptions.");
    expect(back).toContain("Open Subscriptions");
  });

  it("offers Cursor's own sign-in on its one account", () => {
    const html = cards(listing(), [{
      instanceId: "cursor", driverKind: "cursorAgent", displayName: "Cursor",
      snapshot: { state: "available", authenticated: false }, models: { default: "m", options: [] },
      install: { signInCommand: "cursor-agent login" },
    }]);
    const cursor = card(html, "cursor");
    expect(cursor).toContain(">Sign in<");
    expect(cursor).toContain("One Cursor account per computer for now.");
  });

  it("signs in to Meta Muse Code through Muse Code itself, one account per computer, never with a key", () => {
    const muse = (authenticated: boolean): InstanceInfo => ({
      instanceId: "museCode", driverKind: "museCode", displayName: "Muse Code", owner: "company",
      snapshot: authenticated ? { state: "available", authenticated: true } : { state: "unavailable", authenticated: false, reason: "Sign in to Muse Code with your Meta account." },
      models: { default: "muse-wonder-1.0", options: [{ id: "muse-wonder-1.0", label: "Muse Wonder 1.0" }] },
      authentication: { method: "device-code", signOut: true },
    });
    const missing = card(cards(listing(), []), "meta");
    expect(missing).toContain("Meta Muse Code is not set up on this computer yet.");
    expect(missing).not.toContain("Not available yet");
    const signedOut = card(cards(listing(), [muse(false)]), "meta");
    expect(signedOut).toContain('data-engine-sign-in="meta"');
    expect(signedOut).toContain("One Meta Muse Code account per computer for now.");
    expect(signedOut).toContain("https://dev.meta.ai/docs/muse-code/subscriptions");
    expect(signedOut).not.toContain("<input");
    const signedIn = card(cards(listing(), [muse(true)]), "meta");
    expect(signedIn).toContain(strings["providerAccounts.signedIn"]);
    expect(signedIn).not.toContain('data-engine-sign-in="meta"');
  });

  it("signs Nous Research in with a Nous Portal key, never through Hermes", () => {
    const entry = SUBSCRIPTION_CATALOG.find((item) => item.id === "nous")!;
    expect(entry.signIn).toEqual({ kind: "account", provider: "nous" });
    const nous = card(cards(listing()), "nous");
    expect(nous).toContain("Nous Research");
    expect(nous).toContain("https://portal.nousresearch.com/");
    expect(nous).not.toContain("data-engine-sign-in");
    const form = renderToStaticMarkup(createElement(AddAccountForm, { provider: listing().find((row) => row.id === "nous")!, onDone: async () => {}, onCancel: () => {} }));
    expect(form).toContain('type="password"');
  });

  it("connects Z.ai through an API-key account without Hermes setup", () => {
    const entry = SUBSCRIPTION_CATALOG.find((item) => item.id === "zai");
    expect(entry?.signIn).toEqual({ kind: "account", provider: "zai" });
    const markup = card(cards(listing()), "zai");
    expect(markup).toContain('data-add-account="zai"');
    expect(markup).not.toMatch(/Hermes|hermes|curl|data-engine-sign-in/);
    const provider = listing().find((row) => row.id === "zai")!;
    const form = renderToStaticMarkup(createElement(AddAccountForm, { provider, onDone: async () => {}, onCancel: () => {} }));
    expect(form).toContain('type="password"');
    expect(form).toContain("https://z.ai/manage-apikey/apikey-list");
    expect(card(cards(listing({ zai: [{ instanceId: "zai-2", displayName: "Coding", removable: true, signedIn: null, keyConfigured: true }] })), "zai")).toContain("Key saved");
  });

  it("asks the person to name three accounts of one provider", () => {
    const claude = (instanceId: string, displayName: string): InstanceInfo => ({
      instanceId, driverKind: "claudeAgent", displayName, owner: "company",
      snapshot: { state: "available", authenticated: true }, models: { default: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }] },
    });
    vi.stubGlobal("window", {});
    const html = renderToStaticMarkup(createElement(NameAccountsNotice, { instances: [claude("a", "Claude"), claude("b", "Claude"), claude("c", "Work")] }));
    expect(html).toContain("You have 3 Claude accounts. Name them so you can tell them apart.");
    expect(renderToStaticMarkup(createElement(NameAccountsNotice, { instances: [claude("a", "Claude")] }))).toBe("");
  });
});
