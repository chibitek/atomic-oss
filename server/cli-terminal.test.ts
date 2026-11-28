import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { runTerminal } from "./cli-terminal.ts";

const readJson = async (req: IncomingMessage) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : null;
};

describe("chibi terminal", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  /** A server shaped like server/routes/terminal.ts: the shell echoes input
   * back, and "exit\r" ends it with code 3. */
  const start = async () => {
    const seen: { method: string; url: string; body: unknown }[] = [];
    let stream: import("node:http").ServerResponse | undefined;
    server = createServer(async (req, res) => {
      const body = req.method === "GET" ? null : await readJson(req);
      seen.push({ method: req.method!, url: req.url!, body });
      if (req.url === "/api/bots/b1/terminal") return res.end(JSON.stringify({ id: "s1", label: "This computer" }));
      if (req.url === "/api/bots/nope/terminal") return res.writeHead(404).end(JSON.stringify({ error: "no such bot" }));
      if (req.url === "/api/terminal/s1/stream") {
        stream = res;
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.write("\n");
        res.write(`${JSON.stringify({ type: "output", data: "$ " })}\n`);
        return;
      }
      if (req.url === "/api/terminal/s1/input") {
        const data = (body as { data: string }).data;
        stream?.write(`${JSON.stringify({ type: "output", data })}\n`);
        if (data === "exit\r") stream?.end(`${JSON.stringify({ type: "exit", code: 3, signal: null })}\n`);
        return res.end("{}");
      }
      res.end("{}");
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return { port: (server!.address() as AddressInfo).port, seen };
  };

  const io = () => {
    const stdin = new PassThrough();
    let out = "";
    const errors: string[] = [];
    return { stdin, errors, out: () => out, io: { stdin, stdout: { write: (t: string) => (out += t), columns: 120, rows: 40 }, error: (l: string) => errors.push(l) } };
  };

  it("opens a shell, sends keys in order, prints output and returns the shell's exit code", async () => {
    const { port, seen } = await start();
    const t = io();
    const run = runTerminal({ port, botId: "b1", place: "vm" }, t.io);
    await new Promise((r) => setTimeout(r, 50));
    t.stdin.write("ls\r");
    t.stdin.write("exit\r");
    expect(await run).toBe(3);
    expect(t.out()).toBe("$ ls\rexit\r");
    expect(seen[0]).toEqual({ method: "POST", url: "/api/bots/b1/terminal", body: { place: "vm", cols: 120, rows: 40 } });
    expect(seen.filter((r) => r.url.endsWith("/input")).map((r) => r.body)).toEqual([{ data: "ls\r" }, { data: "exit\r" }]);
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", url: "/api/terminal/s1" });
  });

  it("closes the shell on Ctrl-] without sending it", async () => {
    const { port, seen } = await start();
    const t = io();
    const run = runTerminal({ port, botId: "b1", place: "local" }, t.io);
    await new Promise((r) => setTimeout(r, 50));
    t.stdin.write("\x1d");
    expect(await run).toBe(0);
    expect(seen.some((r) => r.url.endsWith("/input"))).toBe(false);
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", url: "/api/terminal/s1" });
  });

  it("says why when the server refuses or is not running", async () => {
    const { port } = await start();
    const t = io();
    expect(await runTerminal({ port, botId: "nope", place: "vm" }, t.io)).toBe(1);
    expect(t.errors).toEqual(["no such bot"]);
    server!.close();
    server = undefined;
    expect(await runTerminal({ port, botId: "b1", place: "vm" }, t.io)).toBe(1);
    expect(t.errors[1]).toContain(`no server answered on port ${port}`);
  });
});
