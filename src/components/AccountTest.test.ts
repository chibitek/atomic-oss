// Every account row says who it is signed in as and carries the same Test
// (AccountTest.tsx): subscription accounts, API-key accounts, single-engine
// subscriptions and engine cards.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";
import { ACCOUNT_PROVIDERS } from "../../shared/provider-accounts";
import { EngineCard } from "./EngineLibrary";
import { ProviderCard, type ProviderRow } from "./ProviderAccounts";
import { SubscriptionCards } from "./SubscriptionCatalog";

const fixture = vi.hoisted(() => ({ instances: [] as InstanceInfo[], bots: [] as Bot[], config: null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: fixture, dispatch: () => {}, refreshInstances: async () => {} }),
}));
afterEach(() => vi.unstubAllGlobals());

const engine = (instanceId: string, driverKind: string, snapshot: InstanceInfo["snapshot"], overrides: Partial<InstanceInfo> = {}): InstanceInfo => ({
  instanceId, driverKind, displayName: instanceId, snapshot, models: { default: "m", options: [] }, ...overrides,
});

function providerCard(provider: ProviderRow, instances: InstanceInfo[]): string {
  vi.stubGlobal("window", {});
  vi.stubGlobal("navigator", { userAgent: "Mac" });
  fixture.instances = instances;
  return renderToStaticMarkup(createElement(ProviderCard, { provider, onChanged: async () => {} }));
}

/** One row's markup: from its Test block back to the start of its list item. */
function row(html: string, instanceId: string): string {
  const at = html.indexOf(`data-account-test="${instanceId}"`);
  expect(at, instanceId).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<li", at), html.indexOf("</li>", at));
}

describe("who each account is, and Test on every row", () => {
  it("shows the email each subscription account is signed in as, and never a signed-out account's", () => {
    const html = providerCard({
      id: "grok", kind: "signIn", label: "Grok subscription", billing: "subscription", driver: "grokAgent",
      accounts: [
        { instanceId: "grok", displayName: "Work", removable: false, signedIn: true },
        { instanceId: "grok-2", displayName: "Team", removable: true, signedIn: true },
        { instanceId: "grok-3", displayName: "Old", removable: true, signedIn: false },
      ],
    }, [
      engine("grok", "grokAgent", { state: "available", authenticated: true, account: { email: "work@example.test" } }),
      engine("grok-2", "grokAgent", { state: "available", authenticated: true, account: { email: "team@example.test" } }),
      engine("grok-3", "grokAgent", { state: "available", authenticated: false, account: { email: "gone@example.test" } }),
    ]);
    expect(row(html, "grok")).toContain("Signed in as work@example.test");
    expect(row(html, "grok-2")).toContain("Signed in as team@example.test");
    expect(html).not.toContain("gone@example.test");
    for (const id of ["grok", "grok-2", "grok-3"]) expect(row(html, id)).toContain(">Test<");
  });

  it("puts Test on every API-key account, with or without a key check, and invents no identity", () => {
    for (const provider of ACCOUNT_PROVIDERS.filter((entry) => entry.kind === "apiKey")) {
      const html = providerCard({
        id: provider.id, kind: "apiKey", label: provider.label, billing: provider.billing, driver: provider.driver,
        accounts: [{ instanceId: `${provider.id}-a`, displayName: "Work", removable: true, signedIn: null, keyConfigured: true }],
      }, [engine(`${provider.id}-a`, provider.driver, { state: "available", authenticated: true })]);
      expect(row(html, `${provider.id}-a`), provider.id).toContain(">Test<");
      expect(html, provider.id).not.toContain("Signed in as");
    }
  });

  it("shows a team name when the engine reports no email", () => {
    const html = providerCard({
      id: "kimi", kind: "signIn", label: "Kimi Code", billing: "subscription", driver: "kimiAgent",
      accounts: [{ instanceId: "kimi", displayName: "Kimi", removable: false, signedIn: true }],
    }, [engine("kimi", "kimiAgent", { state: "available", authenticated: true, account: { organization: "Example Team" } })]);
    expect(row(html, "kimi")).toContain("Signed in as Example Team");
  });

  it("covers a subscription that is one engine: Cursor says who is signed in and can be tested", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Mac" });
    const instances = [engine("cursor", "cursorAgent", { state: "available", authenticated: true, account: { email: "dev@example.test", organization: "Example Team" } })];
    fixture.instances = instances;
    const html = renderToStaticMarkup(createElement(SubscriptionCards, { providers: [], instances, onChanged: async () => {} }));
    const start = html.indexOf('data-subscription="cursor"');
    const cursor = html.slice(start, html.indexOf('data-subscription="', start + 1));
    expect(cursor).toContain('data-account-test="cursor"');
    expect(cursor).toContain("Signed in as dev@example.test");
    expect(cursor).toContain(">Test<");
  });

  it("puts Test on every engine card, names its team in the subtitle, and leaves managed engines alone", () => {
    const render = (instance: InstanceInfo) => renderToStaticMarkup(createElement(EngineCard, { instance, children: null }));
    const card = render(engine("cursor", "cursorAgent", { state: "available", authenticated: true, account: { organization: "Example Team" } }));
    expect(card).toContain('title="Example Team"');
    expect(card).toContain('data-account-test="cursor"');
    expect(render(engine("minimax", "minimax", { state: "available", authenticated: true }))).toContain('data-account-test="minimax"');
    expect(render(engine("org", "claudeAgent", { state: "available", authenticated: true }, { readOnly: true }))).not.toContain("data-account-test");
  });
});
