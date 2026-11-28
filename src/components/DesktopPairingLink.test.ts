import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { DesktopPairingLink, desktopPairingAddresses } from "./DesktopPairingLink";

vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { config: {} }, dispatch: () => {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  setLocale("en");
});

const link = `chibi://pair?address=user-laptop.tail1234.ts.net%3A8810&token=omb_pair_${"d".repeat(43)}&code=123456&tailnetAddress=100.111.133.32`;

describe("desktop pairing link on the host", () => {
  it("lists the tailnet address before the MagicDNS name, each with the companion port", () => {
    expect(desktopPairingAddresses("user-laptop.tail1234.ts.net.", "100.111.133.32", 8810)).toEqual([
      "100.111.133.32:8810",
      "user-laptop.tail1234.ts.net:8810",
    ]);
    expect(desktopPairingAddresses(null, "192.168.1.4", 8810)).toEqual([]);
    expect(desktopPairingAddresses("user-laptop.local", undefined, 8810)).toEqual([]);
  });

  it("shows the full one-time link with a Copy link button and the manual addresses", () => {
    setLocale("en");
    const html = renderToStaticMarkup(createElement(DesktopPairingLink, {
      link,
      addresses: desktopPairingAddresses("user-laptop.tail1234.ts.net", "100.111.133.32", 8810),
    }));
    expect(html).toContain("Connecting another computer?");
    expect(html).toContain("can’t scan this code");
    expect(html).toContain(link.replaceAll("&", "&amp;"));
    expect(html).toContain("Copy link");
    expect(html).toContain("Connect to another computer");
    expect(html).toContain("manual code below");
    expect(html).toContain("Pairing address");
  });
});

describe("Connected workspaces accepts a desktop pairing link", () => {
  it("tells the person a desktop link can be pasted here when the companion client exists", async () => {
    const { ConnectedWorkspacesSettings } = await import("./ConnectedWorkspacesSettings");
    vi.stubGlobal("window", {
      location: { search: "", href: "http://127.0.0.1:8799/", pathname: "/", hash: "" },
      history: { replaceState: () => {} },
      ogb: { environments: { state: () => new Promise(() => {}) }, remoteClient: { active: false } },
    });
    const html = renderToStaticMarkup(createElement(ConnectedWorkspacesSettings));
    expect(html).toContain("data-desktop-link-hint");
    expect(html).toContain("another Atomic desktop over Tailscale");

    vi.stubGlobal("window", {
      location: { search: "", href: "http://127.0.0.1:8799/", pathname: "/", hash: "" },
      history: { replaceState: () => {} },
      ogb: { environments: { state: () => new Promise(() => {}) } },
    });
    expect(renderToStaticMarkup(createElement(ConnectedWorkspacesSettings))).not.toContain("data-desktop-link-hint");
  });
});
