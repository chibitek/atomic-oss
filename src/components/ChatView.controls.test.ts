import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";
import type { ApprovalModeSelector } from "./ApprovalModeSelector";
import type { ModelPicker } from "./ModelPicker";

const fixture = vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return { dispatch: vi.fn(), platform: "other", localReasonCode: "cua-driver-unavailable", localMessage: "", model: null as ComponentProps<typeof ModelPicker> | null,
    approval: null as ComponentProps<typeof ApprovalModeSelector> | null };
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, instances: [{ instanceId: "test", driverKind: "codex", displayName: "Test" } as InstanceInfo] },
    dispatch: fixture.dispatch,
  }) };
});
// The real useCaptionChrome rides along: it only asks this module for the
// window chrome, and these tests render the desktop-neutral layout.
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: fixture.platform }, localComputer: { available: false, reasonCode: fixture.localReasonCode, message: fixture.localMessage } }, ready: true }),
}));
vi.mock("./ModelPicker", () => ({ ModelPicker: (props: ComponentProps<typeof ModelPicker>) => {
  fixture.model = props;
  return createElement("span", { "data-test-model-control": true });
} }));
vi.mock("./ApprovalModeSelector", () => ({ ApprovalModeSelector: (props: ComponentProps<typeof ApprovalModeSelector>) => {
  fixture.approval = props;
  return createElement("span", { "data-test-approval-control": true });
} }));

const { ChatView, ErrorRow } = await import("./ChatView");
afterAll(() => vi.unstubAllGlobals());

const bot: Bot = {
  id: "bot", threadId: "selected", name: "Pepper", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: true, messages: [],
  modelSelection: { instanceId: "test", model: "profile-default" },
  tasks: [{ threadId: "selected", title: "Selected", createdAt: 1, busy: false, activity: "idle",
    modelSelection: { instanceId: "test", model: "thread-model" }, approvalMode: "ask" }],
};

describe("thread control placement", () => {
  it("keeps the composer inert until the deleted thread's replacement transcript arrives", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: { ...bot, awaitingThreadSnapshot: true } }));
    expect(markup).toMatch(/<textarea[^>]*disabled=""[^>]*aria-busy="true"/);
    expect(markup).not.toContain("Finish group setup");
  });
  it("offers trusted modes in the composer without requiring a Full bot default", () => {
    const fullBot = { ...bot, busy: false, approvalMode: "full" as const };
    expect(renderToStaticMarkup(createElement(ChatView, { bot: fullBot }))).not.toContain("Use bot’s Full access for this thread");
    window.ogb = { approvals: { setMode: vi.fn() } } as unknown as NonNullable<Window["ogb"]>;
    expect(renderToStaticMarkup(createElement(ChatView, { bot: fullBot }))).not.toContain("Use bot’s Full access for this thread");
    renderToStaticMarkup(createElement(ChatView, { bot }));
    expect(fixture.approval?.trustedModesAvailable).toBe(true);
    fixture.approval!.onSelect("custom");
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "updateTask", botId: "bot", threadId: "selected", patch: { approvalMode: "custom", approvePlan: false } });
    delete window.ogb;
  });

  it("explains provider safety errors without offering an ineffective Retry", () => {
    const markup = renderToStaticMarkup(createElement(ErrorRow, { message: "Blocked by our safety systems", onRetry: () => {} }));
    expect(markup).toContain("GOD MODE controls tool approvals, not provider safety checks");
    expect(markup).not.toContain("<button");
    expect(renderToStaticMarkup(createElement(ErrorRow, { message: "Network timeout", onRetry: () => {} }))).toContain("<button");
  });
  it("offers the matching macOS Settings and relaunch actions only for a named CUA permission failure", () => {
    fixture.platform = "darwin";
    fixture.localMessage = "Screen Recording required";
    window.ogb = { platform: "darwin", permOpenSettings: vi.fn(), relaunch: vi.fn() } as unknown as NonNullable<Window["ogb"]>;
    const screen = renderToStaticMarkup(createElement(ErrorRow, {
      message: "CUA Driver is not ready for this computer — embedded host failed: Screen Recording required. Relaunch Atomic after granting any missing macOS permission.",
    }));
    expect(screen).toContain("Open Screen Recording Settings");
    expect(screen).toContain("Relaunch Atomic");
    expect(screen).not.toContain("Open Accessibility Settings");
    fixture.localMessage = "Accessibility required";
    const accessibility = renderToStaticMarkup(createElement(ErrorRow, {
      message: "CUA Driver is not ready for this computer — Accessibility required",
    }));
    expect(accessibility).toContain("Open Accessibility Settings");
    expect(accessibility).not.toContain("Open Screen Recording Settings");
    expect(renderToStaticMarkup(createElement(ErrorRow, {
      message: "CUA Driver is not ready for this computer — Screen Recording required",
    }))).not.toContain("Open Screen Recording Settings");
    expect(renderToStaticMarkup(createElement(ErrorRow, { message: "Network timeout" }))).not.toContain("Open Screen Recording Settings");
    fixture.localReasonCode = "remote-server";
    expect(renderToStaticMarkup(createElement(ErrorRow, { message: "CUA Driver is not ready for this computer — Screen Recording required" }))).not.toContain("Open Screen Recording Settings");
    fixture.localReasonCode = "cua-driver-unavailable";
    fixture.platform = "other";
    fixture.localMessage = "";
    delete window.ogb;
  });
  it.each([
    "شغّل الاختبارات\nThen run typecheck\nوبعدها ارفع الفرع",
    "שלום עולם\nThen run typecheck\nתודה רבה",
    `${"مرحبا\n".repeat(10)}Then run typecheck`,
  ])("applies per-line direction to the actual user text, including collapsed messages", (text) => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: {
      ...bot,
      messages: [{ id: "mixed-script", role: "user", kind: "text", at: 1, text }],
    } }));
    // unicode-bidi does not inherit: setting it on the bubble leaves this
    // inner text block LTR. Keep the class directly on the node with prose.
    expect(markup).toMatch(/<div class="chat-text[^"]*">(?:شغّل|שלום|مرحبا)/);
    expect(markup).not.toMatch(/class="[^"]*chat-text[^"\n]*bg-bubble-user/);
  });

  it("keeps the selected thread's model in the header and permissions inside the composer pill", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot }));
    expect(markup.match(/data-test-model-control/g)).toHaveLength(1);
    expect(markup.indexOf("data-test-model-control")).toBeLessThan(markup.indexOf('role="log"'));
    expect(markup.indexOf("rounded-3xl bg-composer")).toBeGreaterThan(-1);
    expect(markup.indexOf("data-test-approval-control")).toBeGreaterThan(markup.indexOf("rounded-3xl bg-composer"));
    expect(markup.indexOf("data-test-approval-control")).toBeLessThan(markup.indexOf("<textarea"));
    expect(markup).not.toContain('aria-label="Thread settings"');
    expect(fixture.model).toMatchObject({ threadId: "selected", bot: { busy: false, modelSelection: { model: "thread-model" } } });
    expect(fixture.approval).toMatchObject({ approvalMode: "ask", disabled: false, trustedModesAvailable: false });
    fixture.approval!.onSelect("auto");
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "updateTask", botId: "bot", threadId: "selected", patch: { approvalMode: "auto", approvePlan: false } });
  });

  it("clips the header row horizontally so its icons cannot paint over a docked side panel", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot }));
    // The row can outgrow the chat column when a docked panel (Inspector,
    // settings) squeezes it; without the clip it overflows into the panel's
    // header. The x-only clip leaves y at its visible default, so the row's
    // dropdown menus still open below the header.
    expect(markup).toMatch(/class="[^"]*@container\/chathead[^"]*overflow-x-clip/);
  });

  it("answers header button hover with the fast Tooltip, not Chromium's slow native title", () => {
    // The report: hovering a header button made its description "take too
    // long to load" — a native `title` waits ~1.5 s before Chromium paints
    // it. Header buttons now hand the label to Tooltip (mounts on hover
    // after a short dwell), so the markup ships the accessible name only.
    const markup = renderToStaticMarkup(createElement(ChatView, { bot }));
    // Find in conversation, History and Bot's computer moved into the More
    // options menu, so the header buttons are now More options and Inspector.
    for (const pattern of [
      /<button[^>]*aria-label="More options"/,
      /<button[^>]*aria-label="Inspector"/,
    ]) {
      const buttonMarkup = pattern.exec(markup)?.[0];
      expect(buttonMarkup, `header button matching ${pattern} should be present`).toBeDefined();
      expect(buttonMarkup).not.toContain("title=");
      // Each header button sits directly inside its Tooltip wrapper span.
      const before = markup.slice(0, pattern.exec(markup)!.index);
      expect(before, `header button matching ${pattern} should be wrapped in Tooltip`).toMatch(/<span class="relative inline-flex[^"]*">$/);
    }
    // Find in conversation is still reachable, as a labelled entry in that menu.
    expect(markup).toMatch(/<button[^>]*aria-pressed="(true|false)"[^>]*>.*Find in conversation/);
  });

  it("drops the duplicate computer button from the top-right header while the composer keeps its place picker", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot }));
    // No header monitor button (its tooltip label was "Bot's computer").
    expect(markup).not.toContain('data-tour="computer"');
    expect(markup).not.toMatch(/<button[^>]*aria-label="Bot's computer"/);
    // The Bot's computer panel stays reachable from More options.
    expect(markup).toMatch(/<button[^>]*aria-pressed="(true|false)"[^>]*>(?:(?!<\/button>).)*Bot(?:'|&#x27;)s computer/s);
    // The composer's "Where this conversation works" picker is untouched.
    expect(markup).toContain('data-testid="place-chip"');
  });

  it.each([
    { role: "user" as const, lane: "max-w-[min(42rem,78%,max(10rem,calc(100%_-_12.5rem)))]" },
    { role: "bot" as const, lane: "max-w-[min(42rem,78%,max(10rem,calc(100%_-_16rem)))]" },
  ])("caps the $role bubble against the actions lane so an opening tray reflows nothing", ({ role, lane }) => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: {
      ...bot, busy: false,
      messages: [{ id: "lane", role, kind: "text", at: 1, text: "a bubble" }],
    } }));
    // The tray used to take its width from the bubble mid-hover: the bubble
    // narrowed and rewrapped taller, the self-end tray rode the growing row
    // and bottom-follow re-scrolled the transcript, the pointer fell off the
    // tray, hover snapped back, and the row flickered open/shut forever, the
    // report from a small window with the Inspector docked. Reserving the
    // lane in the cap keeps the bubble still while the tray opens.
    expect(markup).toContain(lane);
    expect(markup).not.toContain("max-w-[min(42rem,78%)] rounded-2xl");
  });

  it("keeps both controls hidden for remote clients", () => {
    window.ogb = { remoteClient: { active: true } } as NonNullable<Window["ogb"]>;
    const markup = renderToStaticMarkup(createElement(ChatView, { bot }));
    expect(markup).not.toContain("data-test-model-control");
    expect(markup).not.toContain("data-test-approval-control");
    delete window.ogb;
  });
});
