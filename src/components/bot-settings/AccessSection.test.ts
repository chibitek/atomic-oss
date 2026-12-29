import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StoreProvider, type Bot } from "@/state/store";
import type { useBotSettingsDerived } from "./useBotSettingsDerived";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  mcpError: false,
  servers: null as null | Array<{ name: string; enabled: boolean }>,
  accounts: [] as Array<{ id: string; provider: "google" | "microsoft"; email: string; status: "connected" | "reauth" }>,
  botGrant: "opt-in" as "opt-in" | "all-company-bots",
}));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: original.initialState, dispatch: fixture.dispatch }) };
});
vi.mock("@/lib/mcp-servers", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/mcp-servers")>(),
  useMcpServers: () => ({ servers: fixture.servers, error: fixture.mcpError, refresh: vi.fn() }),
}));

vi.mock("../AccountsSettings", async (importOriginal) => ({
  ...await importOriginal<typeof import("../AccountsSettings")>(),
  useConnectedAccounts: () => ({
    status: { storage: "file", botGrant: fixture.botGrant, providers: [{ id: "google", accounts: fixture.accounts }] },
    error: null,
    refresh: vi.fn(),
  }),
}));

// DesktopCapabilities reads `window.ogb` at module scope for its context
// default; the src test suite runs under vitest's "node" environment (no
// window), so it must be stubbed the same way SidebarBotListItem.test.ts does.
vi.mock("../DesktopCapabilities", () => ({
  useDesktopCapabilities: () => ({ capabilities: { host: { homeDir: undefined } } }),
}));

const { AccessSection, DisabledReason, useReasonActions } = await import("./AccessSection");

// WorkingFolder (moved into this file) reads window.ogb?.pickFolder directly
// at render time, same "node" environment gap as above — stub per test, the
// way desktop.test.ts and EngineUpdateNotice.test.ts do.
beforeEach(() => { vi.stubGlobal("window", {}); fixture.dispatch.mockReset(); fixture.mcpError = false; fixture.servers = null; fixture.accounts = []; fixture.botGrant = "opt-in"; });
afterEach(() => vi.unstubAllGlobals());

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1",
    threadId: "thread-1",
    name: "Scout",
    title: "Scout",
    description: "",
    notifications: false,
    color: "green",
    unread: false,
    modelSelection: { instanceId: "local", model: "test-model" },
    messages: [],
    ...overrides,
  };
}

function makeDerived(overrides: Partial<ReturnType<typeof useBotSettingsDerived>> = {}): ReturnType<typeof useBotSettingsDerived> {
  return {
    patch: vi.fn(),
    engine: undefined,
    canCoordinate: false,
    canUseAccounts: true,
    canUseVps: false,
    canUseBrowser: false,
    desktopBrowser: false,
    browserBlockedOnWindows: false,
    browserFeature: true,
    browserAllowed: true,
    browserEnabled: false,
    browserSelectable: false,
    browserDisabledReason: "The built-in browser needs the Atomic desktop app",
    sectionName: "General",
    currentChief: undefined,
    botRoutines: [],
    activeBotRoutines: 0,
    localSelectable: false,
    localDisabledReason: null,
    activeState: "idle",
    mascotMotion: null,
    ...overrides,
  } as ReturnType<typeof useBotSettingsDerived>;
}

function render(bot: Bot, derived = makeDerived()) {
  return renderToStaticMarkup(
    createElement(StoreProvider, null, createElement(AccessSection, { bot, derived })),
  );
}

describe("AccessSection always-allowed list", () => {
  it("shows a long MCP server name in full, wrapping instead of truncating", () => {
    fixture.servers = [{ name: "chibitek-mochii-production-workspace-mcp-server-for-administrators", enabled: true }];
    const markup = render(makeBot());
    const name = markup.match(/<div class="([^"]*)" data-mcp-name="[^"]*">([^<]*)<\/div>/);
    expect(name?.[2]).toBe("chibitek-mochii-production-workspace-mcp-server-for-administrators");
    expect(name?.[1]).toContain("wrap-anywhere");
    expect(name?.[1]).not.toContain("truncate");
  });

  it("keeps per-bot MCP changes disabled while any task is active", () => {
    fixture.servers = [{ name: "notes", enabled: true }, { name: "offline", enabled: false }];
    const markup = render(makeBot({ busy: true, mcpServers: ["notes"] }));
    expect(markup).toContain('disabled="" aria-label="Let this bot use notes"');
    expect(markup).toContain('disabled="" aria-label="Let this bot use offline"');
    expect(markup).toMatch(/<button type="button" disabled=""[^>]*>Use every enabled server<\/button>/);
    expect(markup.match(/The bot is working\. Try again when it&#x27;s idle\./g)).toHaveLength(1);
    expect(markup).toContain("Individual tool approvals depend on the engine and approval mode.");
    const idle = render(makeBot({ mcpServers: ["notes"] }));
    expect(idle).not.toContain('disabled="" aria-label="Let this bot use notes"');
    expect(idle).toContain('disabled="" aria-label="Let this bot use offline"');
    expect(idle).not.toContain("The bot is working.");
  });

  it("points connecting an app at MCP servers, not a separate connection flow", () => {
    const markup = render(makeBot());
    expect(markup).not.toContain("Connect an app");
    expect(markup).toContain("Add an MCP server…");
  });

  it("offers a retry instead of a permanent MCP loading state after a read failure", () => {
    fixture.mcpError = true;
    fixture.servers = [{ name: "notes", enabled: true }];
    const markup = render(makeBot());
    expect(markup).toContain("Could not refresh MCP servers.");
    expect(markup).toContain("Retry");
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('disabled="" aria-label="Let this bot use notes"');
  });

  it("shows a placeholder when nothing is standing yet", () => {
    const markup = render(makeBot());
    expect(markup).toContain("Nothing standing yet.");
  });

  it("lists each always-allowed entry with a Remove button", () => {
    const markup = render(makeBot({ alwaysAllow: ["shell.run", "fs.write"] }));
    expect(markup).toContain("shell.run");
    expect(markup).toContain("fs.write");
    expect(markup).toContain('aria-label="Remove shell.run from always allowed"');
    expect(markup).toContain('aria-label="Remove fs.write from always allowed"');
    expect(markup).not.toContain("Nothing standing yet.");
  });
});

describe("AccessSection account grant display", () => {
  const twoAccounts = [
    { id: "acct-a", provider: "google" as const, email: "a@example.com", status: "connected" as const },
    { id: "acct-b", provider: "google" as const, email: "b@example.com", status: "connected" as const },
  ];

  it("shows every connected account on with no stored allowlist under the default policy", () => {
    fixture.botGrant = "all-company-bots";
    fixture.accounts = twoAccounts;
    const markup = render(makeBot());
    expect(markup).toContain("Every connected account works in every bot");
    expect(markup).toMatch(/aria-label="Let this bot use a@example\.com"[^>]*aria-checked="true"/);
    expect(markup).toMatch(/aria-label="Let this bot use b@example\.com"[^>]*aria-checked="true"/);
    expect(markup).not.toContain("The last account cannot be turned off here");
  });

  it("keeps switches off until toggled under opt-in", () => {
    fixture.botGrant = "opt-in";
    fixture.accounts = twoAccounts;
    const markup = render(makeBot());
    expect(markup).toContain("Choose which of your accounts this bot may use");
    expect(markup).toMatch(/aria-label="Let this bot use a@example\.com"[^>]*aria-checked="false"/);
  });

  it("locks the last account on with an explanation under the default policy", () => {
    fixture.botGrant = "all-company-bots";
    fixture.accounts = [twoAccounts[0]!];
    const markup = render(makeBot());
    expect(markup).toContain("The last account cannot be turned off here");
    expect(markup).toMatch(/disabled="" aria-label="Let this bot use a@example\.com"[^>]*aria-checked="true"/);
  });

  it("shows an allowlisted account on and the rest off under the default policy", () => {
    fixture.botGrant = "all-company-bots";
    fixture.accounts = twoAccounts;
    const markup = render(makeBot({ accounts: ["acct-a"] }));
    expect(markup).toMatch(/aria-label="Let this bot use a@example\.com"[^>]*aria-checked="true"/);
    expect(markup).toMatch(/aria-label="Let this bot use b@example\.com"[^>]*aria-checked="false"/);
  });
});

type Node = ReactElement<{ children?: ReactNode; onClick?: () => void; text?: string; action?: { label: string; onClick: () => void } | null }>;
const nodes = (value: ReactNode): Node[] => {
  if (!isValidElement(value)) return [];
  const node = value as Node;
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
};
/** The reasons AccessSection itself renders, with the buttons they carry. */
function sectionReasons(bot: Bot, derived: ReturnType<typeof useBotSettingsDerived>) {
  let tree!: ReturnType<typeof AccessSection>;
  function Capture() { tree = AccessSection({ bot, derived }); return tree; }
  renderToStaticMarkup(createElement(StoreProvider, null, createElement(Capture)));
  return nodes(tree).filter((node) => node.type === DisabledReason).map((node) => node.props);
}

describe("AccessSection reasons for switches that can't change", () => {
  it("has no connected-apps card: apps connect through MCP servers", () => {
    const markup = render(makeBot());
    expect(markup).not.toMatch(/connected apps/i);
    expect(markup).not.toContain("More apps");
  });

  it("explains an MCP server switched off for the whole app, next to its switch", () => {
    fixture.servers = [{ name: "notes", enabled: true }, { name: "offline", enabled: false }];
    const markup = render(makeBot({ mcpServers: ["notes"] }));
    expect(markup).toMatch(/offline<\/div><p[^>]*>Turned off for the whole app\. Turn it on in Plugins &gt; MCP servers\. <button[^>]*>Open MCP servers<\/button><\/p><\/div><button[^>]*disabled="" aria-label="Let this bot use offline"/);
    expect(markup).not.toMatch(/notes<\/div><p/);
  });

  it("gives every MCP row the busy reason while the bot is working", () => {
    fixture.servers = [{ name: "notes", enabled: true }, { name: "search", enabled: true }];
    const markup = render(makeBot({ busy: true }));
    expect(markup.match(/The bot is working\. Try again when it&#x27;s idle\./g)).toHaveLength(2);
  });

  it("explains accounts this engine can't use", () => {
    fixture.accounts = [
      { id: "acct-a", provider: "google", email: "a@example.com", status: "connected" },
      { id: "acct-b", provider: "google", email: "b@example.com", status: "connected" },
    ];
    const markup = render(makeBot({ accounts: ["acct-a"] }), makeDerived({ canUseAccounts: false }));
    // the granted one can still be switched off, so it carries no reason
    expect(markup).toMatch(/a@example\.com<\/div><\/div><button[^>]*aria-label="Let this bot use a@example\.com"/);
    expect(markup).toMatch(/b@example\.com<\/div><p[^>]*>This engine can&#x27;t use accounts\. <button[^>]*>Change engine<\/button>/);
  });

  it("says why Browser and This computer can't be picked under Works on", () => {
    const derived = makeDerived({
      desktopBrowser: true,
      browserFeature: false,
      browserEnabled: false,
      browserSelectable: false,
      browserDisabledReason: "The built-in browser is switched off under App Settings → Experimental",
      localSelectable: false,
      localDisabledReason: "The selected provider cannot request approvals for local computer actions.",
    });
    const markup = render(makeBot(), derived);
    expect(markup).toContain("This computer isn&#x27;t available: The selected provider cannot request approvals for local computer actions.");
    expect(markup).toContain("Browser isn&#x27;t available: The built-in browser is switched off under App Settings → Experimental");
    expect(markup).toMatch(/Turned off for the whole app\. Turn it on in Settings &gt; Experimental\. <button[^>]*>Open Experimental<\/button>/);
    const reasons = sectionReasons(makeBot(), derived);
    expect(reasons.find((props) => props.text?.startsWith("This computer"))!.action!.label).toBe("Change engine");
    reasons.find((props) => props.text?.startsWith("Browser isn't"))!.action!.onClick();
    expect(fixture.dispatch.mock.calls).toEqual([
      [{ type: "toggleSettings", open: false }],
      [{ type: "toggleAppSettings", open: true, section: "experimental" }],
    ]);
  });

  it("opens Settings > Marketplace > MCP servers from a server's reason", () => {
    let actions!: ReturnType<typeof useReasonActions>;
    function Capture() { actions = useReasonActions(makeBot()); return null; }
    renderToStaticMarkup(createElement(StoreProvider, null, createElement(Capture)));
    actions.mcpPlugins.onClick();
    expect(fixture.dispatch.mock.calls).toEqual([
      [{ type: "toggleSettings", open: false }],
      [{ type: "toggleAppSettings", open: true, section: "mcpServers" }],
    ]);
  });
});
