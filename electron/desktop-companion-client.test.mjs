import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import http, { createServer } from "node:http";
import { createConnection } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DESKTOP_COMPANION_FIELD,
  desktopCompanionAccess,
  desktopCompanionRendererArguments,
  desktopCompanionProxyTarget,
  isTailnetIPv4,
  localTailnetAddress,
  parseDesktopPairingLink,
  normalizeTailscaleCompanionEndpoint,
  normalizeDesktopCompanionEndpoint,
  pairDesktopCompanion,
  proxyDesktopCompanionApi,
  proxyDesktopCompanionUpgrade,
  startDesktopCompanionRelay,
  withDesktopCompanionAccess,
  withoutDesktopCompanionAccess,
} from "./desktop-companion-client.mjs";

const token = `omb_${"a".repeat(43)}`;
const deviceId = "123e4567-e89b-12d3-a456-426614174000";
const access = {
  endpoint: "http://host.example-tailnet.ts.net:8810",
  token,
  deviceId,
  serverName: "Office computer",
};

const servers = [];
const sockets = [];
const tempDirs = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("desktop companion endpoint", () => {
  it("preserves the local-origin boundary while marking companion client mode", () => {
    expect(desktopCompanionRendererArguments("http://127.0.0.1:8799", null)).toEqual([
      "--omb-local-origin=http://127.0.0.1:8799",
    ]);
    expect(desktopCompanionRendererArguments("http://127.0.0.1:8798", access)).toEqual([
      "--omb-local-origin=http://127.0.0.1:8798",
      "--openmausbot-remote-client",
    ]);
  });

  it("accepts only Tailscale MagicDNS until Atomic has its own managed domain", () => {
    expect(normalizeTailscaleCompanionEndpoint("host.example-tailnet.ts.net")).toBe(
      "http://host.example-tailnet.ts.net:8810",
    );
    expect(normalizeTailscaleCompanionEndpoint("http://HOST.example-tailnet.ts.net:9910/")).toBe(
      "http://host.example-tailnet.ts.net:9910",
    );
    for (const endpoint of [
      // upstream's hosted tunnel domain is no longer trusted
      "https://c-opaque.openmausbot.com",
      "c-opaque.openmausbot.com",
      "https://unrelated.example.com",
      "http://c-opaque.openmausbot.com",
      "http://10.0.0.4:8810",
      "http://host.local:8810",
      "https://10.0.0.4",
      "http://host.example-tailnet.ts.net/path",
      "https://c-opaque.openmausbot.com/path",
      "http://user@host.example-tailnet.ts.net",
      "http://host.example-tailnet.ts.net.evil.test",
      "https://c-opaque.openmausbot.com.evil.test",
    ]) {
      expect(normalizeDesktopCompanionEndpoint(endpoint), endpoint).toBe("");
    }
  });

  it("validates, adds, and removes the encrypted credential document field", () => {
    const hostedAccess = { ...access, endpoint: "https://c-opaque.openmausbot.com" };
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: hostedAccess })).toBeNull();

    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: access })).toEqual(access);
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: { ...access, token: "bad" } })).toBeNull();
    expect(withDesktopCompanionAccess({ existing: true }, access)).toEqual({
      existing: true,
      [DESKTOP_COMPANION_FIELD]: access,
    });
    expect(withoutDesktopCompanionAccess({ existing: true, [DESKTOP_COMPANION_FIELD]: access })).toEqual({
      existing: true,
    });
  });
});

describe("desktop companion pairing", () => {
  it("sends the six-digit pairing request and accepts a valid device credential", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ token, device: { id: deviceId }, serverName: "Office computer" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      pairDesktopCompanion({
        endpoint: "host.example-tailnet.ts.net",
        code: "123456",
        deviceName: "Laptop",
        requestId: "request-00000001",
        fetchImpl,
      }),
    ).resolves.toEqual(access);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://host.example-tailnet.ts.net:8810/api/pair");
    expect(options.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(options.body)).toEqual({
      code: "123456",
      deviceName: "Laptop",
      pairRequestId: "request-00000001",
    });
  });

  it("refuses to pair through upstream's hosted companion domain", async () => {
    const fetchImpl = vi.fn();
    await expect(pairDesktopCompanion({
      endpoint: "https://c-opaque.openmausbot.com",
      code: "654321",
      deviceName: "Desktop client",
      requestId: "request-https-01",
      fetchImpl,
    })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects bad codes and surfaces a sidecar error without returning secrets", async () => {
    await expect(
      pairDesktopCompanion({ endpoint: access.endpoint, code: "123", deviceName: "Laptop" }),
    ).rejects.toThrow("six-digit");
    await expect(
      pairDesktopCompanion({
        endpoint: access.endpoint,
        code: "123456",
        deviceName: "Laptop",
        fetchImpl: async () => new Response(JSON.stringify({ error: "Pairing window closed" }), { status: 403 }),
      }),
    ).rejects.toThrow("Pairing window closed");
  });
});

const pairToken = `omb_pair_${"b".repeat(43)}`;
const tailnetInterfaces = { utun4: [{ family: "IPv4", internal: false, address: "100.90.1.2" }] };
const wifiOnly = { en0: [{ family: "IPv4", internal: false, address: "192.168.1.20" }] };
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const desktopLink = (overrides = {}) => {
  const url = new URL("chibi://pair");
  const params = {
    address: "user-laptop.tail1234.ts.net:8810",
    token: pairToken,
    code: "123456",
    endpoints: b64([
      { url: "http://user-laptop.tail1234.ts.net:8810", kind: "tailnet", priority: 0 },
      { url: "http://192.168.1.40:8810", kind: "lan", priority: 100 },
    ]),
    tailnetAddress: "100.111.133.32",
    ...overrides,
  };
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
};
const pairedResponse = () => new Response(JSON.stringify({ token, device: { id: deviceId }, serverName: "user-laptop" }), {
  status: 200,
  headers: { "content-type": "application/json" },
});

describe("desktop companion over a Tailscale address", () => {
  it("accepts 100.64/10 tailnet addresses over HTTP and still refuses other raw IPs", () => {
    expect(isTailnetIPv4("100.111.133.32")).toBe(true);
    expect(isTailnetIPv4("100.128.0.1")).toBe(false);
    expect(normalizeDesktopCompanionEndpoint("100.111.133.32")).toBe("http://100.111.133.32:8810");
    expect(normalizeDesktopCompanionEndpoint("100.111.133.32:9910")).toBe("http://100.111.133.32:9910");
    expect(normalizeDesktopCompanionEndpoint("http://100.111.133.32:8810/")).toBe("http://100.111.133.32:8810");
    for (const endpoint of ["100.128.0.1", "http://100.63.0.1:8810", "https://100.111.133.32", "http://100.111.133.32/pair", "192.168.1.40:8810"]) {
      expect(normalizeDesktopCompanionEndpoint(endpoint), endpoint).toBe("");
    }
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: { ...access, endpoint: "http://100.111.133.32:8810" } })?.endpoint)
      .toBe("http://100.111.133.32:8810");
  });

  it("detects whether this computer itself is on a tailnet", () => {
    expect(localTailnetAddress(tailnetInterfaces)).toBe("100.90.1.2");
    expect(localTailnetAddress(wifiOnly)).toBeNull();
    expect(localTailnetAddress({ lo0: [{ family: "IPv4", internal: true, address: "100.90.1.2" }] })).toBeNull();
  });

  it("reads a copied desktop link: tailnet address first, MagicDNS next, LAN dropped, token preferred", () => {
    expect(parseDesktopPairingLink(desktopLink())).toEqual({
      endpoints: ["http://100.111.133.32:8810", "http://user-laptop.tail1234.ts.net:8810"],
      credential: pairToken,
    });
    expect(parseDesktopPairingLink(desktopLink({ token: "bad" }))?.credential).toBe("123456");
    expect(parseDesktopPairingLink(desktopLink({ tailnetAddress: "192.168.1.40", endpoints: undefined })))
      .toEqual({ endpoints: ["http://user-laptop.tail1234.ts.net:8810"], credential: pairToken });
    expect(parseDesktopPairingLink(desktopLink({ address: "192.168.1.40:8810", tailnetAddress: undefined, endpoints: undefined }))?.endpoints)
      .toEqual([]);
    expect(parseDesktopPairingLink("https://bots.example.com/pair#code=ABCD")).toBeNull();
    expect(parseDesktopPairingLink("user-laptop.tail1234.ts.net")).toBeNull();
  });

  it("pairs from a link through the tailnet address with the high-entropy token", async () => {
    const fetchImpl = vi.fn(async () => pairedResponse());
    await expect(pairDesktopCompanion({
      endpoint: desktopLink(),
      code: "",
      deviceName: "Erick desktop",
      requestId: "request-00000002",
      fetchImpl,
      interfaces: tailnetInterfaces,
    })).resolves.toEqual({ endpoint: "http://100.111.133.32:8810", token, deviceId, serverName: "user-laptop" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://100.111.133.32:8810/api/pair");
    expect(JSON.parse(options.body)).toEqual({ code: pairToken, deviceName: "Erick desktop", pairRequestId: "request-00000002" });
  });

  it("falls back to MagicDNS with the same request id when the address does not answer", async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(pairedResponse());
    const result = await pairDesktopCompanion({
      endpoint: desktopLink(),
      deviceName: "Erick desktop",
      requestId: "request-00000003",
      fetchImpl,
      interfaces: tailnetInterfaces,
    });
    expect(result.endpoint).toBe("http://user-laptop.tail1234.ts.net:8810");
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "http://100.111.133.32:8810/api/pair",
      "http://user-laptop.tail1234.ts.net:8810/api/pair",
    ]);
    expect(fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).pairRequestId)).toEqual([
      "request-00000003",
      "request-00000003",
    ]);
  });

  it("stops at the first refusal instead of spending the code on another route", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "that pairing credential is not right" }), { status: 401 }));
    await expect(pairDesktopCompanion({ endpoint: desktopLink(), fetchImpl, interfaces: tailnetInterfaces }))
      .rejects.toThrow("that pairing credential is not right");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("never sends a credential to a 100.x address while this computer is off the tailnet", async () => {
    const fetchImpl = vi.fn(async () => pairedResponse());
    await expect(pairDesktopCompanion({ endpoint: "100.111.133.32", code: "123456", fetchImpl, interfaces: wifiOnly }))
      .rejects.toThrow("Connect this computer to Tailscale");
    expect(fetchImpl).not.toHaveBeenCalled();
    // A link still reaches the MagicDNS route, which Tailscale itself must resolve.
    await pairDesktopCompanion({ endpoint: desktopLink(), fetchImpl, interfaces: wifiOnly });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(["http://user-laptop.tail1234.ts.net:8810/api/pair"]);
  });

  it("reports every unreachable route and refuses links without a Tailscale route", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("fetch failed"); });
    await expect(pairDesktopCompanion({ endpoint: desktopLink(), fetchImpl, interfaces: tailnetInterfaces }))
      .rejects.toThrow("100.111.133.32:8810 or user-laptop.tail1234.ts.net:8810");
    await expect(pairDesktopCompanion({
      endpoint: desktopLink({ address: "192.168.1.40:8810", tailnetAddress: undefined, endpoints: undefined }),
      fetchImpl,
    })).rejects.toThrow("no Tailscale address");
  });

  it("refuses to relay to a saved 100.x host once this computer leaves the tailnet", () => {
    const res = { headersSent: false, writeHead: vi.fn(), end: vi.fn() };
    proxyDesktopCompanionApi({ url: "/api/config", headers: {} }, res, { ...access, endpoint: "http://100.111.133.32:8810" }, () => false);
    expect(res.writeHead).toHaveBeenCalledWith(502, expect.any(Object));
    expect(String(res.end.mock.calls[0][0])).toContain("not connected to Tailscale");
    expect(String(res.end.mock.calls[0][0])).not.toContain(token);
  });
});

describe("desktop companion loopback relay", () => {
  it("pins absolute-form and network-path requests to the paired origin", () => {
    expect(desktopCompanionProxyTarget(access.endpoint, "http://evil.test/api/bots?x=1").href).toBe(
      `${access.endpoint}/api/bots?x=1`,
    );
    expect(desktopCompanionProxyTarget(access.endpoint, "//evil.test/api/events").href).toBe(
      `${access.endpoint}/api/events`,
    );
  });

  it("serves the UI only on loopback and never includes the bearer in the page", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omb-desktop-client-"));
    tempDirs.push(directory);
    fs.writeFileSync(path.join(directory, "index.html"), "<h1>Remote client</h1>");
    const relay = await startDesktopCompanionRelay({ access, staticDir: directory, ports: [0] });
    servers.push(relay.server);
    const address = relay.server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Remote client");
    expect(html).not.toContain(token);
    const relayOrigin = `http://127.0.0.1:${address.port}`;
    const sameOrigin = await fetch(`${relayOrigin}/`, { headers: { origin: relayOrigin } });
    expect(sameOrigin.status).toBe(200);
    const foreignLoopbackOrigin = await fetch(`${relayOrigin}/`, {
      headers: { origin: "http://127.0.0.1:65534" },
    });
    expect(foreignLoopbackOrigin.status).toBe(403);
  });

  it("closes an outbound event stream when its loopback client disconnects", async () => {
    let remoteClosed;
    const remoteClosedPromise = new Promise((resolve) => {
      remoteClosed = resolve;
    });
    const companion = createServer((req, res) => {
      req.once("close", remoteClosed);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: ready\n\n");
    });
    servers.push(companion);
    const companionPort = await new Promise((resolve) =>
      companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));

    const relay = createServer((req, res) => proxyDesktopCompanionApi(
      req,
      res,
      { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
    ));
    servers.push(relay);
    const relayPort = await new Promise((resolve) =>
      relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));
    const response = await fetch(`http://127.0.0.1:${relayPort}/api/events`);
    const reader = response.body.getReader();
    expect(await reader.read()).toMatchObject({ done: false });
    await reader.cancel();

    await expect(Promise.race([
      remoteClosedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("outbound SSE stayed open")), 2_000)),
    ])).resolves.toBeUndefined();
  });

  it("injects the paired bearer into a VPS viewer WebSocket without forwarding browser Origin", async () => {
    let received = null;
    const companion = createServer();
    companion.on("upgrade", (req, socket) => {
      sockets.push(socket);
      received = {
        authorization: req.headers.authorization,
        origin: req.headers.origin,
        path: req.url,
      };
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n"
          + "Upgrade: websocket\r\n"
          + "Connection: Upgrade\r\n"
          + "Sec-WebSocket-Accept: test\r\n\r\n"
          + "remote-viewer-ready",
      );
    });
    servers.push(companion);
    const companionPort = await new Promise((resolve) =>
      companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));

    const upgraded = new Set();
    const relay = createServer();
    relay.on("upgrade", (req, socket, head) =>
      proxyDesktopCompanionUpgrade(
        req,
        socket,
        head,
        { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
        upgraded,
      ));
    servers.push(relay);
    const relayPort = await new Promise((resolve) =>
      relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));

    const response = await new Promise((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: relayPort });
      sockets.push(socket);
      let text = "";
      socket.setEncoding("utf8");
      socket.once("connect", () => socket.write(
        "GET /vps-viewer/session-id/websockify HTTP/1.1\r\n"
          + `Host: 127.0.0.1:${relayPort}\r\n`
          + "Origin: http://127.0.0.1:8798\r\n"
          + "Connection: Upgrade\r\n"
          + "Upgrade: websocket\r\n"
          + "Sec-WebSocket-Key: dGVzdA==\r\n"
          + "Sec-WebSocket-Version: 13\r\n\r\n",
      ));
      socket.on("data", (chunk) => {
        text += chunk;
        if (text.includes("remote-viewer-ready")) resolve(text);
      });
      socket.once("error", reject);
      socket.setTimeout(2_000, () => reject(new Error("desktop relay WebSocket timed out")));
    });

    expect(response).toContain("101 Switching Protocols");
    expect(received).toEqual({
      authorization: `Bearer ${token}`,
      origin: undefined,
      path: "/vps-viewer/session-id/websockify",
    });
    for (const socket of upgraded) socket.destroy();
  });

  it("answers a request target that is not a URL with 400 and keeps serving", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omb-desktop-client-"));
    tempDirs.push(directory);
    fs.writeFileSync(path.join(directory, "index.html"), "<h1>Remote client</h1>");
    const relay = await startDesktopCompanionRelay({ access, staticDir: directory, ports: [0] });
    servers.push(relay.server);
    const { port } = relay.server.address();
    const status = await new Promise((resolve, reject) => {
      const sent = http.request({ hostname: "127.0.0.1", port, path: "//[" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      sent.on("error", reject);
      sent.end();
    });
    expect(status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it("survives a reset on either end of a viewer WebSocket and closes the other end", async () => {
    for (const reset of ["browser", "companion"]) {
      let companionSocket;
      const companion = createServer();
      companion.on("upgrade", (_req, socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        companionSocket = socket;
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nready");
      });
      servers.push(companion);
      const companionPort = await new Promise((resolve) =>
        companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));
      const relay = createServer();
      relay.on("upgrade", (req, socket, head) => proxyDesktopCompanionUpgrade(
        req,
        socket,
        head,
        { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
        new Set(),
      ));
      servers.push(relay);
      const relayPort = await new Promise((resolve) =>
        relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));

      const browser = createConnection({ host: "127.0.0.1", port: relayPort });
      sockets.push(browser);
      browser.on("error", () => {});
      await new Promise((resolve) => {
        let text = "";
        browser.setEncoding("utf8");
        browser.on("data", (chunk) => {
          text += chunk;
          if (text.includes("ready")) resolve();
        });
        browser.once("connect", () => browser.write(
          "GET /vps-viewer/session-id/websockify HTTP/1.1\r\n"
            + `Host: 127.0.0.1:${relayPort}\r\n`
            + "Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
        ));
      });
      const survivor = reset === "browser" ? companionSocket : browser;
      // The companion's server socket is half-open by default: its peer going away shows as `end`.
      const closed = new Promise((resolve) => {
        survivor.once("end", resolve);
        survivor.once("close", resolve);
      });
      (reset === "browser" ? browser : companionSocket).resetAndDestroy();
      await expect(Promise.race([
        closed,
        new Promise((_, fail) => setTimeout(() => fail(new Error(`${reset} reset left the other end open`)), 2_000)),
      ])).resolves.not.toBe("timeout");
    }
  });
});
