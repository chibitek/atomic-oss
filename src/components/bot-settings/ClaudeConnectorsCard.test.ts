import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bot } from "@/state/store";
import type { BotClaudeConnectorsView } from "../../../shared/subscription-bots";

const fixture = vi.hoisted(() => ({ view: null as BotClaudeConnectorsView | null, save: vi.fn() }));
vi.mock("@/lib/subscription-bots", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/subscription-bots")>(),
  useBotClaudeConnectors: () => ({ view: fixture.view, error: null, refresh: vi.fn(), save: fixture.save }),
}));

const { ClaudeConnectorsCard } = await import("./ClaudeConnectorsCard");
const { toggledOff, subscriptionPickerInstances } = await import("@/lib/subscription-bots");

const bot: Bot = {
  id: "bot-1", threadId: "t-1", name: "Claude", title: "", description: "", notifications: false, color: "green", unread: false,
  modelSelection: { instanceId: "claude", model: "claude-opus-5" }, messages: [],
};
const base = { appWide: false, restricted: false, enabled: true, state: "ok" as const, accountLabel: "Claude", connectors: [] };
const render = () => renderToStaticMarkup(createElement(ClaudeConnectorsCard, { bot }));

beforeEach(() => { vi.stubGlobal("window", {}); fixture.view = null; });
afterEach(() => vi.unstubAllGlobals());

describe("Connected via Claude in a bot's Access settings", () => {
  it("shows a long connector name in full beside its badge, wrapping instead of truncating", () => {
    fixture.view = { ...base, engine: "claude", connectors: [{ name: "Intuit QuickBooks Online Accounting for Chibitek Administrators", state: "connected", on: true }] };
    const name = render().match(/<span class="([^"]*)" data-mcp-name="[^"]*">([^<]*)<\/span>/);
    expect(name?.[2]).toBe("Intuit QuickBooks Online Accounting for Chibitek Administrators");
    expect(name?.[1]).toContain("wrap-anywhere");
    expect(name?.[1]).not.toContain("truncate");
  });

  it("lists each connector of the bot's Claude account with the badge and its own switch", () => {
    fixture.view = { ...base, engine: "claude", connectors: [
      { name: "Slack", state: "connected", on: true },
      { name: "Intuit QuickBooks", state: "needs-auth", on: false },
    ] };
    const html = render();
    expect(html).toContain("Slack");
    expect(html).toContain("Intuit QuickBooks");
    expect(html.match(/data-connected-via-claude/g)).toHaveLength(2);
    expect(html).toContain("Connected via Claude");
    expect(html).toContain("Let this bot use Slack");
    expect(html).toContain("Needs sign-in at claude.ai.");
    expect(html).toContain("Manage at claude.ai");
  });

  it("shows none on another engine, with a note", () => {
    fixture.view = { ...base, engine: "other", accountLabel: undefined };
    const html = render();
    expect(html).not.toContain("data-connected-via-claude");
    expect(html).toContain("doesn&#x27;t run on Claude");
    expect(html).not.toContain("Manage at claude.ai");
  });

  it("toggles one connector off and back on", () => {
    const view: BotClaudeConnectorsView = { ...base, engine: "claude", connectors: [
      { name: "Slack", state: "connected", on: true }, { name: "Gmail", state: "connected", on: false },
    ] };
    expect(toggledOff(view, "Slack")).toEqual(["Gmail", "Slack"]);
    expect(toggledOff(view, "Gmail")).toEqual([]);
  });
});

describe("a subscription bot's model picker", () => {
  const instances = [
    { instanceId: "claude", models: { default: "claude-sonnet-5", options: [{ id: "claude-sonnet-5" }, { id: "claude-opus-5" }] } },
    { instanceId: "codex", models: { default: "gpt-5.5", options: [{ id: "gpt-5.5" }] } },
    { instanceId: "antigravity", models: { default: "gemini-3.5-pro", options: [{ id: "gemini-3.5-pro" }, { id: "claude-sonnet-5" }] } },
  ];
  it("offers only its own account and its provider's own models", () => {
    expect(subscriptionPickerInstances({}, instances)).toHaveLength(3);
    expect(subscriptionPickerInstances({ subscription: { instanceId: "claude", provider: "claude", owner: "company" } }, instances)
      .map((instance) => instance.instanceId)).toEqual(["claude"]);
    const gemini = subscriptionPickerInstances({ subscription: { instanceId: "antigravity", provider: "gemini", owner: "company" } }, instances);
    expect(gemini.map((instance) => instance.models.options.map((option) => option.id))).toEqual([["gemini-3.5-pro"]]);
  });

  it("offers the Nous Research bot only Nous Portal models, whoever made them", () => {
    const hermes = { instanceId: "hermes", models: { default: "hermes-default", options: [
      { id: "hermes-default" }, { id: "nous:moonshotai/kimi-k3" }, { id: "nous:z-ai/glm-5.2" }, { id: "kimi-coding:kimi-k3" }, { id: "openrouter:qwen/qwen3.8-max" },
    ] } };
    const [nous] = subscriptionPickerInstances({ subscription: { instanceId: "hermes", provider: "nous", owner: "company" } }, [hermes]);
    expect(nous!.models.options.map((option) => option.id)).toEqual(["nous:moonshotai/kimi-k3", "nous:z-ai/glm-5.2"]);
    expect(nous!.models.default).toBe("nous:moonshotai/kimi-k3");
  });
});
