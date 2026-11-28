import { describe, expect, it } from "vitest";
import {
  isDesktopPairingLink,
  companionPairingLink,
  companionPairingRoute,
  companionPairingRoutePin,
  companionPairingRoutePinAvailable,
} from "./companion-pairing";
import { tailnetNameBlocksHttps } from "../../shared/tailnet-name";

describe("companionPairingLink", () => {
  const token = `omb_pair_${"a".repeat(43)}`;
  const secretPublicKey = "BIPBQ12_dWnF1DZLsTZO3Vg0NGjds5-jp9h3jhjr2To7bJelczS0LM82rfXV68PmSJhz2ePosj3fL974XckCpDU";

  const decodedEndpoints = (link: string) => {
    const encoded = new URL(link).searchParams.get("endpoints");
    if (!encoded) return null;
    const padded = encoded.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
  };

  it("carries the dialable address, one-time token, fallback code, and display name", () => {
    const link = companionPairingLink({
      address: "macbook.tail1234.ts.net",
      port: 8810,
      code: "004209",
      token,
      name: "Milind's Mac",
      secretPublicKey,
    });

    const url = new URL(link!);
    expect(url.protocol).toBe("chibi:");
    expect(url.host).toBe("pair");
    expect(url.searchParams.get("address")).toBe("macbook.tail1234.ts.net:8810");
    expect(url.searchParams.get("token")).toBe(token);
    expect(url.searchParams.get("code")).toBe("004209");
    expect(url.searchParams.get("name")).toBe("Milind's Mac");
    expect(url.searchParams.get("secretKey")).toBe(secretPublicKey);
  });

  it("carries the tailnet address as a rename-proof identifier, and only a tailnet one", () => {
    const base = { address: "ct-mac.tail1234.ts.net", port: 8810, code: "004209", token };
    const link = companionPairingLink({ ...base, tailnetAddress: "100.125.39.118" });
    expect(new URL(link!).searchParams.get("tailnetAddress")).toBe("100.125.39.118");
    for (const bad of ["10.0.12.54", "8.8.8.8", "100.128.0.1", "mac.ts.net", ""]) {
      expect(new URL(companionPairingLink({ ...base, tailnetAddress: bad })!).searchParams.has("tailnetAddress")).toBe(false);
    }
  });

  it("writes spaces as %20, since the iPhone keeps a \"+\" as a literal plus", () => {
    const link = companionPairingLink({ address: "macbook.tail1234.ts.net", port: 8810, code: "004209", token, name: "Erick Grau's C++ computer", secretPublicKey })!;
    expect(link).toContain("name=Erick%20Grau%27s%20C%2B%2B%20computer");
    expect(link).not.toMatch(/\?[^#]*\+/);
    const phone = new URLSearchParams(new URL(link).search.slice(1).replace(/\+/g, "%2B"));
    expect(phone.get("name")).toBe("Erick Grau's C++ computer");
  });

  it("omits malformed secure-entry keys instead of advertising an unusable key", () => {
    const base = { address: "mac.local", port: 8810, code: "123456", token };
    expect(new URL(companionPairingLink({ ...base, secretPublicKey: secretPublicKey.slice(1) })!)
      .searchParams.get("secretKey")).toBeNull();
    expect(new URL(companionPairingLink({ ...base, secretPublicKey: `A${secretPublicKey.slice(1)}` })!)
      .searchParams.get("secretKey")).toBeNull();
  });

  it("refuses to make a link from an invalid pairing window", () => {
    expect(companionPairingLink({ address: "", port: 8810, code: "123456", token })).toBeNull();
    expect(companionPairingLink({ address: "mac.local", port: 0, code: "123456", token })).toBeNull();
    expect(companionPairingLink({ address: "mac.local", port: 8810, code: "12345", token })).toBeNull();
    expect(companionPairingLink({ address: "mac.local", port: 8810, code: "123456", token: "weak" })).toBeNull();
  });

  it("makes an IPv6 address unambiguous", () => {
    const link = companionPairingLink({ address: "2001:db8::1", port: 8810, code: "123456", token });
    expect(new URL(link!).searchParams.get("address")).toBe("[2001:db8::1]:8810");
  });

  it("carries the ordered fallback hosts, comma-joined", () => {
    const link = companionPairingLink({
      address: "macbook.tail1234.ts.net",
      port: 8810,
      code: "004209",
      token,
      hosts: ["macbook.tail1234.ts.net", "192.168.1.42", "openmausbot-abcd1234.local"],
    });
    expect(new URL(link!).searchParams.get("hosts")).toBe(
      "macbook.tail1234.ts.net,192.168.1.42,openmausbot-abcd1234.local",
    );
  });

  it("carries sorted typed endpoints as URL-safe base64 JSON while preserving legacy fields", () => {
    const link = companionPairingLink({
      address: "192.168.1.42",
      port: 8810,
      code: "004209",
      token,
      hosts: ["192.168.1.42", "openmausbot-abcd1234.local"],
      endpoints: [
        { url: "http://192.168.1.42:8810", kind: "lan", priority: 200 },
        { url: "https://Device-123.Companion.Example/", kind: "hosted", priority: 0 },
        { url: "http://openmausbot-abcd1234.local:8810", kind: "bonjour", priority: 300 },
      ],
    });

    const url = new URL(link!);
    expect(url.searchParams.get("address")).toBe("192.168.1.42:8810");
    expect(url.searchParams.get("hosts")).toBe("192.168.1.42,openmausbot-abcd1234.local");
    expect(url.searchParams.get("endpoints")).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodedEndpoints(link!)).toEqual([
      { url: "https://device-123.companion.example", kind: "hosted", priority: 0 },
      { url: "http://192.168.1.42:8810", kind: "lan", priority: 200 },
      { url: "http://openmausbot-abcd1234.local:8810", kind: "bonjour", priority: 300 },
    ]);
  });

  it("filters malformed or transport-mismatched typed endpoints", () => {
    const link = companionPairingLink({
      address: "mac.local",
      port: 8810,
      code: "004209",
      token,
      endpoints: [
        { url: "http://hosted.example", kind: "hosted", priority: 0 },
        { url: "https://192.168.1.42:8810", kind: "lan", priority: 200 },
        { url: "http://mac.local:8810/path", kind: "bonjour", priority: 300 },
        { url: "http://mac.local:0", kind: "bonjour", priority: 300 },
        { url: "http://mac.local:65536", kind: "bonjour", priority: 300 },
        { url: "http://mac.local:8810", kind: "bonjour", priority: 300 },
      ],
    });
    expect(decodedEndpoints(link!)).toEqual([
      { url: "http://mac.local:8810", kind: "bonjour", priority: 300 },
    ]);
  });

  it("drops unusable fallback hosts without breaking the link", () => {
    // A bad candidate costs the phone one failed dial at most, and an empty
    // list is a link that simply carries no fallbacks — pairing still works.
    const link = companionPairingLink({
      address: "mac.local",
      port: 8810,
      code: "004209",
      token,
      hosts: ["  192.168.1.42  ", "", "has space", "has/slash", "a,b"],
    });
    const url = new URL(link!);
    expect(url.searchParams.get("hosts")).toBe("192.168.1.42");
    expect(url.searchParams.get("address")).toBe("mac.local:8810");

    const none = companionPairingLink({ address: "mac.local", port: 8810, code: "004209", token, hosts: [] });
    expect(new URL(none!).searchParams.get("hosts")).toBeNull();
  });

  it("makes the automatic QR hosted-only even when Tailscale and LAN are advertised", () => {
    const endpoints = [
      { url: "https://device.openmausbot.com", kind: "hosted" as const, priority: 0 },
      { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet" as const, priority: 100 },
      { url: "http://192.168.1.42:8810", kind: "lan" as const, priority: 200 },
    ];
    const route = companionPairingRoute({
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      lan: "192.168.1.42",
      hosts: ["mac.tail1234.ts.net", "192.168.1.42"],
      endpoints,
    }, "automatic");

    expect(route).toEqual({
      address: "device.openmausbot.com",
      port: 443,
      hosts: ["device.openmausbot.com"],
      endpoints: [endpoints[0]],
    });
    const link = companionPairingLink({ ...route!, code: "004209", token });
    const url = new URL(link!);
    expect(url.searchParams.get("address")).toBe("device.openmausbot.com:443");
    expect(url.searchParams.get("hosts")).toBe("device.openmausbot.com");
    expect(url.searchParams.get("hosts")).not.toContain("192.168.1.42");
    expect(url.searchParams.get("hosts")).not.toContain("tail1234.ts.net");
    expect(decodedEndpoints(link!)).toEqual([endpoints[0]]);
    expect(companionPairingRoutePin({
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      lan: "192.168.1.42",
      hosts: ["mac.tail1234.ts.net", "192.168.1.42"],
      endpoints,
    }, "automatic")?.protectedEndpoint?.kind).toBe("hosted");
  });

  it("refuses automatic pairing when hosted HTTPS is not ready", () => {
    const source = {
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      lan: "192.168.1.42",
      hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"],
      endpoints: [
        { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet" as const, priority: 0 },
        { url: "http://192.168.1.42:8810", kind: "lan" as const, priority: 100 },
      ],
    };

    expect(companionPairingRoute(source, "automatic")).toBeNull();
    expect(companionPairingRoutePin(source, "automatic")).toBeNull();
  });

  it("pins the protected automatic transport instead of downgrading the live QR to LAN", () => {
    const opened = {
      port: 8810,
      lan: "192.168.1.42",
      hosts: ["192.168.1.42"],
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted" as const, priority: 0 },
        { url: "http://192.168.1.42:8810", kind: "lan" as const, priority: 200 },
      ],
    };
    const pin = companionPairingRoutePin(opened, "automatic");
    expect(pin?.protectedEndpoint).toEqual({
      url: "https://device.openmausbot.com",
      kind: "hosted",
      priority: 0,
    });
    expect(pin?.route).toMatchObject({
      address: "device.openmausbot.com",
      port: 443,
      hosts: ["device.openmausbot.com"],
    });

    const withdrawn = {
      ...opened,
      endpoints: [{ url: "http://192.168.1.42:8810", kind: "lan" as const, priority: 200 }],
    };
    expect(companionPairingRoute(withdrawn, "automatic")).toBeNull();
    expect(companionPairingRoutePinAvailable(withdrawn, pin!)).toBe(false);
    expect(pin?.route.endpoints?.map((endpoint) => endpoint.kind)).toEqual(["hosted"]);
  });

  it("does not substitute a different protected transport for the pinned one", () => {
    const opened = {
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted" as const, priority: 0 },
        { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet" as const, priority: 100 },
      ],
    };
    const pin = companionPairingRoutePin(opened, "automatic");
    expect(pin?.protectedEndpoint?.kind).toBe("hosted");
    expect(companionPairingRoutePinAvailable({
      endpoints: [opened.endpoints[1]],
    }, pin!)).toBe(false);
  });

  it("selects hosted HTTPS regardless of an unprotected endpoint's priority", () => {
    expect(companionPairingRoutePin({
      port: 8810,
      lan: "192.168.1.42",
      endpoints: [
        { url: "http://192.168.1.42:8810", kind: "lan", priority: 0 },
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 100 },
      ],
    }, "automatic")?.route).toEqual({
      address: "device.openmausbot.com",
      port: 443,
      hosts: ["device.openmausbot.com"],
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 100 },
      ],
    });
  });

  it("makes the explicitly selected LAN route first without losing protected upgrades", () => {
    const route = companionPairingRoute({
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      lan: "192.168.1.42",
      hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"],
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 0 },
        { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet", priority: 100 },
        { url: "http://192.168.1.42:8810", kind: "lan", priority: 200 },
        { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
      ],
    }, "local");

    expect(route?.address).toBe("192.168.1.42");
    expect(route?.port).toBe(8810);
    expect(route?.hosts).toEqual([
      "192.168.1.42",
      "openmausbot-aa.local",
    ]);
    const link = companionPairingLink({ ...route!, code: "004209", token });
    expect(new URL(link!).searchParams.get("address")).toBe("192.168.1.42:8810");
    expect(decodedEndpoints(link!)).toEqual([
      { url: "http://192.168.1.42:8810", kind: "lan", priority: 0 },
      { url: "https://device.openmausbot.com", kind: "hosted", priority: 100 },
      { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet", priority: 200 },
      { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
    ]);
  });

  it("carries the Tailscale route after the LAN route in a Wi-Fi QR, reserved-label names included", () => {
    // The exact shape this Mac's sidecar advertises: no hosted route, and a
    // MagicDNS label no CA will certify. Pairing uses plain HTTP inside the
    // tailnet, so the name still belongs in the QR.
    const tailnet = "http://ct---user-mbp.tail1234.ts.net:8810";
    const route = companionPairingRoute({
      port: 8810,
      tailscale: "100.125.39.118",
      tailnetName: "ct---user-mbp.tail1234.ts.net",
      lan: "10.0.12.54",
      hosts: ["ct---user-mbp.tail1234.ts.net", "10.0.12.54", "openmausbot-aa.local"],
      endpoints: [
        { url: tailnet, kind: "tailnet", priority: 100 },
        { url: "http://10.0.12.54:8810", kind: "lan", priority: 200 },
        { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
      ],
      discovery: { advertising: true, name: "Mac" },
    }, "local");

    expect(route?.address).toBe("10.0.12.54");
    const link = companionPairingLink({ ...route!, code: "004209", token });
    expect(decodedEndpoints(link!)).toEqual([
      { url: "http://10.0.12.54:8810", kind: "lan", priority: 0 },
      { url: tailnet, kind: "tailnet", priority: 100 },
      { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 200 },
    ]);
    // The pin stays valid for a local-first QR even as routes refresh.
    const pin = companionPairingRoutePin({
      port: 8810,
      lan: "10.0.12.54",
      endpoints: route!.endpoints,
    }, "local");
    expect(pin?.protectedEndpoint).toBeNull();
    expect(pin?.route.endpoints?.map((endpoint) => endpoint.kind)).toEqual(["lan", "tailnet", "bonjour"]);
  });

  it("detects MagicDNS names no certificate authority will issue for", () => {
    expect(tailnetNameBlocksHttps("ct---user-mbp-m5-max-128gb.tail1234.ts.net")).toBe(true);
    expect(tailnetNameBlocksHttps("ab--mac.tail1234.ts.net.")).toBe(true);
    expect(tailnetNameBlocksHttps("xn--mnchen-3ya.tail1234.ts.net")).toBe(false);
    expect(tailnetNameBlocksHttps("mac-mini.tail1234.ts.net")).toBe(false);
    expect(tailnetNameBlocksHttps("a-b--c.tail1234.ts.net")).toBe(false);
    expect(tailnetNameBlocksHttps(null)).toBe(false);
  });

  it("keeps an explicitly selected Tailscale route off cleartext LAN fallbacks", () => {
    const route = companionPairingRoute({
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      lan: "192.168.1.42",
      hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"],
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 0 },
        { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet", priority: 100 },
        { url: "http://192.168.1.42:8810", kind: "lan", priority: 200 },
        { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
      ],
    }, "tailscale");

    expect(route).toMatchObject({
      address: "mac.tail1234.ts.net",
      port: 8810,
      hosts: ["mac.tail1234.ts.net"],
    });
    const link = companionPairingLink({ ...route!, code: "004209", token });
    expect(decodedEndpoints(link!)).toEqual([
      { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet", priority: 0 },
      { url: "https://device.openmausbot.com", kind: "hosted", priority: 100 },
    ]);
    expect(new URL(link!).searchParams.get("hosts")).toBe("mac.tail1234.ts.net");
  });

  it("refuses a Tailscale label that is not a MagicDNS ts.net name", () => {
    expect(companionPairingRoute({
      port: 8810,
      tailnetName: "attacker.example",
      endpoints: [
        { url: "http://attacker.example:8810", kind: "tailnet", priority: 0 },
      ],
    }, "tailscale")).toBeNull();
  });

  it("refuses explicit local pairing when no LAN or Bonjour route exists", () => {
    expect(companionPairingRoute({
      port: 8810,
      tailnetName: "mac.tail1234.ts.net",
      hosts: ["mac.tail1234.ts.net"],
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 0 },
        { url: "http://mac.tail1234.ts.net:8810", kind: "tailnet", priority: 100 },
      ],
    }, "local")).toBeNull();
  });

  it("uses an advertised Bonjour route when no LAN address is available", () => {
    const route = companionPairingRoute({
      port: 8810,
      hosts: ["mac.tail1234.ts.net", "openmausbot-aa.local"],
      discovery: { advertising: true, name: "openmausbot-aa.local" },
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 0 },
        { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
      ],
    }, "local");

    expect(route?.address).toBe("openmausbot-aa.local");
    expect(route?.hosts?.[0]).toBe("openmausbot-aa.local");
    expect(route?.endpoints?.map((endpoint) => endpoint.kind)).toEqual(["bonjour", "hosted"]);
  });

  it("does not treat an inactive synthetic Bonjour name as a reachable local route", () => {
    expect(companionPairingRoute({
      port: 8810,
      hosts: ["mac.tail1234.ts.net", "openmausbot-aa.local"],
      discovery: { advertising: false, name: "openmausbot-aa.local" },
      endpoints: [
        { url: "https://device.openmausbot.com", kind: "hosted", priority: 0 },
        { url: "http://openmausbot-aa.local:8810", kind: "bonjour", priority: 300 },
      ],
    }, "local")).toBeNull();
  });
});

describe("isDesktopPairingLink", () => {
  it("recognises the host's pairing link so the client skips the six-digit field", () => {
    const link = companionPairingLink({
      address: "user-laptop.tail1234.ts.net",
      port: 8810,
      code: "123456",
      token: `omb_pair_${"c".repeat(43)}`,
      tailnetAddress: "100.111.133.32",
    });
    expect(link).toContain("tailnetAddress=100.111.133.32");
    expect(isDesktopPairingLink(link)).toBe(true);
    expect(isDesktopPairingLink(`  ${link}  `)).toBe(true);
  });

  it.each(["", "chibi://pair", "chibi://join/abc", "100.111.133.32", "https://bots.example.com/pair#code=ABCD", "chibi://pair?a b"])(
    "rejects %s",
    (value) => expect(isDesktopPairingLink(value)).toBe(false),
  );
});
