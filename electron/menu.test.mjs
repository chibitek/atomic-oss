import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { name: "Atomic" },
  Menu: { buildFromTemplate: (template) => template },
}));

import { buildApplicationMenu } from "./menu.mjs";

describe("buildApplicationMenu", () => {
  const originalPlatform = process.platform;

  function withPlatform(platform, fn) {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    try {
      return fn();
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    }
  }

  const environments = [{ id: "x", name: "X", origin: "http://localhost" }];
  const build = (platform, overrides = {}) =>
    withPlatform(platform, () =>
      buildApplicationMenu({
        environments,
        activeId: "x",
        onSwitch: vi.fn(),
        onAddFromClipboard: vi.fn(),
        onForget: vi.fn(),
        ...overrides,
      }),
    );

  it("macOS app menu wires an explicit Settings item to the settings callback", () => {
    const onOpenSettings = vi.fn();
    const template = build("darwin", { onOpenSettings });
    const item = template[0].submenu.find((entry) => entry.label === "Settings…");
    expect(item).toBeDefined();
    expect(item.accelerator).toBe("CmdOrCtrl+,");
    expect(item.click).toBeTypeOf("function");
    item.click();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it.each(["linux", "win32"])("does not add an app menu on %s", (platform) => {
    const template = build(platform);
    expect(template[0].role).toBe("fileMenu");
    for (const item of template) {
      expect(item.label).not.toBe("Atomic");
    }
  });

  it.each(["darwin", "linux", "win32"])("offers native organisation sign-in while a hosted workspace is active on %s", platform => {
    const onOrganizationSignIn = vi.fn();
    const template = build(platform, { onOrganizationSignIn });
    const item = template.find(entry => entry.label === "Server").submenu.find(entry => entry.id === "organization-sign-in");
    expect(item.label).toBe("Sign in with organisation…");
    item.click();
    expect(onOrganizationSignIn).toHaveBeenCalledOnce();
  });

  it.each(["darwin", "linux", "win32"])("Help menu opens the feedback form on %s", (platform) => {
    const onSendFeedback = vi.fn();
    const template = build(platform, { onSendFeedback });
    const help = template.find((entry) => entry.role === "help");
    expect(help).toBeDefined();
    const ids = help.submenu.map((entry) => entry.id);
    expect(ids).toEqual(["send-feedback", "report-bug"]);
    help.submenu[0].click();
    help.submenu[1].click();
    expect(onSendFeedback.mock.calls).toEqual([["idea"], ["bug"]]);
  });

  it("keeps Local unchecked while a paired computer is the choice", () => {
    const onSwitch = vi.fn();
    const template = build("darwin", {
      activeId: "local",
      usingCompanion: true,
      companion: { serverName: "Office host" },
      onSwitch,
      onCompanion: vi.fn(),
    });
    const server = template.find((entry) => entry.label === "Server").submenu;
    const local = server.find((entry) => entry.id === "workspace-local");
    const paired = server.find((entry) => entry.id === "workspace-companion");
    const hosted = server.find((entry) => entry.type === "radio" && entry.id !== "workspace-local" && entry.id !== "workspace-companion");
    expect(local.label).toBe("Local (this computer)");
    expect(local.checked).toBe(false);
    expect(paired.checked).toBe(true);
    expect(hosted.checked).toBe(false);
    local.click();
    expect(onSwitch).toHaveBeenCalledWith("local");
  });

  it("leaves Help out when no feedback handler is wired", () => {
    expect(build("darwin").find((entry) => entry.role === "help")).toBeUndefined();
  });

  it("View menu zoom items notify the renderer instead of using the builtin zoom roles", () => {
    const onZoom = vi.fn();
    const template = build("darwin", { onZoom });
    expect(template.some((entry) => entry.role === "viewMenu")).toBe(false);
    const view = template.find((entry) => entry.label === "View");
    expect(view).toBeDefined();
    expect(view.submenu.map((item) => item.role).filter(Boolean)).toEqual(["reload", "forceReload", "toggleDevTools", "togglefullscreen"]);
    const zoomItems = view.submenu.filter((item) => item.label);
    expect(zoomItems.map((item) => [item.label, item.accelerator])).toEqual([
      ["Reset Zoom", "CmdOrCtrl+0"],
      ["Zoom In", "CmdOrCtrl+Plus"],
      ["Zoom Out", "CmdOrCtrl+-"],
    ]);
    for (const item of zoomItems) item.click();
    expect(onZoom.mock.calls).toEqual([["reset"], ["in"], ["out"]]);
  });
});
