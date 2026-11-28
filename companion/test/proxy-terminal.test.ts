// The Terminal screen through the sidecar: closed to a paired phone until the
// computer owner turns terminal access on for that device, streamed frame by
// frame once it is, tagged with the authenticated device for the harness, and
// cut the moment the device is disconnected.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { createProxyHandler } from "../src/proxy.ts";
import { denyReason, isTerminalAccess } from "../src/routes.ts";

const TOKEN = "omb_terminal_token";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => {
    server.closeAllConnections?.();
    return new Promise((done) => server.close(done));
  }));
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return (server.address() as AddressInfo).port;
}

describe("terminal routes from a paired phone", () => {
  it("allowlists exactly the four terminal routes", () => {
    for (const [method, path] of [
      ["POST", "/api/bots/b1/terminal"],
      ["GET", "/api/terminal/t1/stream"],
      ["POST", "/api/terminal/t1/input"],
      ["DELETE", "/api/terminal/t1"],
    ]) {
      expect(isTerminalAccess(method, path)).toBe(true);
      expect(denyReason({ method, path, authenticated: true })).toBeNull();
    }
    expect(denyReason({ method: "GET", path: "/api/terminal/t1", authenticated: true })?.status).toBe(404);
    expect(denyReason({ method: "POST", path: "/api/terminal/../bots/terminal", authenticated: true })?.status).toBe(404);
    expect(denyReason({ method: "POST", path: "/api/bots/b1/terminal", authenticated: false })?.status).toBe(401);
  });

  it("refuses until terminal access is on, then streams and is cut on disconnect", async () => {
    const seen: Array<{ path: string; device?: string }> = [];
    let streamClosed = false;
    let pushFrame: (line: string) => void = () => {};
    const harnessPort = await listen((req, res) => {
      seen.push({ path: req.url ?? "", device: req.headers["x-openmausbot-companion-device"] as string | undefined });
      if (req.url === "/api/terminal/t1/stream") {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        pushFrame = (line) => res.write(`${line}\n`);
        pushFrame(JSON.stringify({ type: "output", data: "$ " }));
        res.on("close", () => { streamClosed = true; });
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "t1", label: "Local VM" }));
    });

    let terminalAccess = false;
    const proxy = createProxyHandler({
      harnessPort,
      authenticate: (token) => token === TOKEN ? { id: "phone-1", cloudDesktopAccess: true, terminalAccess } : null,
      redeem: () => ({ error: "not used" }),
      serverName: () => "Test computer",
    });
    const port = await listen(proxy);
    const call = (method: string, path: string, body?: unknown) => fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

    const refused = await call("POST", "/api/bots/b1/terminal", { place: "vm" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain("terminal access is off");
    expect(seen).toEqual([]);

    terminalAccess = true;
    const opened = await call("POST", "/api/bots/b1/terminal", { place: "vm" });
    expect(await opened.json()).toEqual({ id: "t1", label: "Local VM" });
    expect(seen[0]).toEqual({ path: "/api/bots/b1/terminal", device: "phone-1" });

    const stream = await call("GET", "/api/terminal/t1/stream");
    expect(stream.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    // The first frame arrives while the stream is still open: not buffered
    // into one JSON body at the end.
    expect(decoder.decode((await reader.read()).value)).toBe('{"type":"output","data":"$ "}\n');
    pushFrame(JSON.stringify({ type: "output", data: "ls\r\n" }));
    expect(decoder.decode((await reader.read()).value)).toBe('{"type":"output","data":"ls\\r\\n"}\n');

    proxy.disconnectDevice("phone-1");
    await expect(reader.read()).rejects.toThrow();
    await new Promise((done) => setTimeout(done, 50));
    expect(streamClosed).toBe(true);
  });
});
