// Desktop-to-desktop pairing over a Tailscale address, end to end through the
// real pieces: the host's pairing link builder (src/lib/companion-pairing.ts),
// the host companion's device listener and registry, and the client desktop's
// Electron pairing code. Only the network is simulated: the client dials the
// host's 100.x tailnet address, which this test routes to a loopback listener.
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { companionPairingLink } from "../../src/lib/companion-pairing.ts";
import { DeviceRegistry } from "../src/devices.ts";
import { createProxyHandler } from "../src/proxy.ts";
import { DATA_DIR } from "../src/state.ts";
// @ts-expect-error -- untyped Electron main-process module
import { pairDesktopCompanion } from "../../electron/desktop-companion-client.mjs";

const TAILNET_ADDRESS = "100.111.133.32";
const TAILNET_NAME = "user-laptop.tail1234.ts.net";
const onTailnet = { utun4: [{ family: "IPv4", internal: false, address: "100.90.1.2" }] };

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  })));
});
beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

/** The host companion's device port, reachable only through `dial`. */
async function hostCompanion(registry: DeviceRegistry) {
  const server = createServer(createProxyHandler({
    harnessPort: 1,
    authenticate: (token) => registry.authenticate(token) ?? null,
    redeem: (code, name, requestId) => registry.redeem(code, name, requestId),
    serverName: () => "user-laptop",
  }));
  servers.push(server);
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
  const dialed: string[] = [];
  // Only the tailnet address answers; MagicDNS is "broken by a DNS filter".
  const dial = (url: string, init: RequestInit) => {
    const target = new URL(url);
    dialed.push(target.host);
    if (target.hostname !== TAILNET_ADDRESS) return Promise.reject(new TypeError("getaddrinfo ENOTFOUND"));
    return fetch(`http://127.0.0.1:${port}${target.pathname}`, init);
  };
  return { dial, dialed };
}

function hostLink(registry: DeviceRegistry): string {
  const window = registry.openPairing();
  const link = companionPairingLink({
    address: TAILNET_NAME,
    port: 8810,
    code: window.code,
    token: window.token,
    endpoints: [{ url: `http://${TAILNET_NAME}:8810`, kind: "tailnet", priority: 0 }],
    tailnetAddress: TAILNET_ADDRESS,
  });
  if (!link) throw new Error("the host did not build a pairing link");
  return link;
}

describe("pairing one desktop to another over a Tailscale address", () => {
  it("redeems the copied link through the 100.x address and gets a working device token", async () => {
    const registry = new DeviceRegistry();
    const { dial, dialed } = await hostCompanion(registry);

    const access = await pairDesktopCompanion({
      endpoint: hostLink(registry),
      code: "",
      deviceName: "Erick MacBook desktop",
      fetchImpl: dial,
      interfaces: onTailnet,
    });

    expect(access.endpoint).toBe(`http://${TAILNET_ADDRESS}:8810`);
    expect(access.serverName).toBe("user-laptop");
    expect(dialed).toEqual([`${TAILNET_ADDRESS}:8810`]);
    expect(registry.authenticate(access.token)?.name).toBe("Erick MacBook desktop");
  });

  it("redeems a copied link only once", async () => {
    const registry = new DeviceRegistry();
    const { dial } = await hostCompanion(registry);
    const link = hostLink(registry);
    await pairDesktopCompanion({ endpoint: link, deviceName: "First", fetchImpl: dial, interfaces: onTailnet });

    await expect(pairDesktopCompanion({ endpoint: link, deviceName: "Second", fetchImpl: dial, interfaces: onTailnet }))
      .rejects.toThrow("no pairing is in progress");
    expect(registry.list().map((device) => device.name)).toEqual(["First"]);
  });

  it("accepts the typed address and six-digit code instead of the link", async () => {
    const registry = new DeviceRegistry();
    const { dial } = await hostCompanion(registry);
    const { code } = registry.openPairing();

    const access = await pairDesktopCompanion({
      endpoint: TAILNET_ADDRESS,
      code,
      deviceName: "Legion desktop",
      fetchImpl: dial,
      interfaces: onTailnet,
    });
    expect(registry.authenticate(access.token)?.name).toBe("Legion desktop");
  });
});
