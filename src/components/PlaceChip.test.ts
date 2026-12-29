import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";

vi.stubGlobal("window", {});
const mockState = vi.hoisted(() => ({ config: null as unknown }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    useStore: () => ({
      state: {
        ...original.initialState,
        config: mockState.config,
        instances: [{
          instanceId: "test",
          driverKind: "grokAgent",
          displayName: "Grok",
          snapshot: { state: "available" },
          capabilities: { computerMcp: true, browserMcp: true },
        } as InstanceInfo],
      },
      dispatch: vi.fn(),
    }),
  };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({
    capabilities: {
      dictation: { available: false },
      host: { packaged: true, platform: "darwin" },
      localComputer: { available: true, support: "supported", enabled: true, status: "enabled" },
    },
    ready: true,
  }),
}));

const { PlaceChip, PlaceChipPanelSection } = await import("./PlaceChip");
afterAll(() => vi.unstubAllGlobals());

const bot = {
  id: "bot",
  threadId: "thread",
  name: "Rio",
  title: "",
  description: "",
  color: "green",
  notifications: true,
  unread: false,
  busy: false,
  messages: [],
  computer: "local",
  modelSelection: { instanceId: "test", model: "grok-4.6" },
} as Bot;

describe("PlaceChip composer trigger", () => {
  it("is icon-only, with the place name in the accessible name and tooltip", () => {
    const html = renderToStaticMarkup(createElement(PlaceChip, {
      bot,
      live: false,
      onPin: () => {},
    } satisfies ComponentProps<typeof PlaceChip>));
    expect(html).toContain('data-testid="place-chip"');
    expect(html).toContain('aria-label="Where this conversation works: This computer"');
    expect(html).toContain("This computer — From this bot&#x27;s Works on setting");
    expect(html).not.toMatch(/<span class="truncate">This computer<\/span>/);
  });
});

describe("PlaceChip Bot's computer section", () => {
  const withBrowser = () => { mockState.config = { features: { browser: true }, browserEngine: { kind: "engine" } }; };
  afterAll(() => { mockState.config = null; });
  const render = (panelOpen: boolean, savedView: "computer" | "routines" | "browser" | "terminal" = "computer") =>
    renderToStaticMarkup(createElement(PlaceChipPanelSection, {
      bot, panelOpen, savedView, onOpen: () => {}, onHide: () => {},
    }));

  it("offers Bot's computer plus Computer, Routines, Browser and Terminal shortcuts", () => {
    withBrowser();
    const html = render(false);
    expect(html).toContain('data-testid="place-chip-panel-toggle"');
    expect(html).toContain("Bot&#x27;s computer");
    for (const [view, label] of [["computer", "Computer"], ["routines", "Routines"], ["browser", "Browser"], ["terminal", "Terminal"]]) {
      expect(html).toContain('data-testid="place-chip-panel-' + view + '"');
      expect(html).toContain(">" + label + "</span>");
    }
  });

  it("turns the main row into Hide while the panel is open and marks the shown tab", () => {
    withBrowser();
    const html = render(true, "terminal");
    expect(html).toContain("Hide Bot&#x27;s computer");
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="place-chip-panel-terminal"/);
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="place-chip-panel-browser"/);
  });

  it("leaves out Browser while the built-in browser is off, like the panel itself", () => {
    mockState.config = null;
    const html = render(false);
    expect(html).not.toContain('data-testid="place-chip-panel-browser"');
    expect(html).toContain('data-testid="place-chip-panel-terminal"');
  });

  it("does not mark a tab as shown while the panel is closed", () => {
    expect(render(false, "terminal")).not.toContain('aria-pressed="true"');
  });

  it("keeps the composer computer icon clickable while a turn runs, so the panel stays reachable", () => {
    const html = renderToStaticMarkup(createElement(PlaceChip, { bot, live: true, disabled: true, onPin: () => {} }));
    expect(html).toMatch(/<button[^>]*data-testid="place-chip"[^>]*>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="place-chip"/);
    expect(html).toContain('data-locked="true"');
  });
});
