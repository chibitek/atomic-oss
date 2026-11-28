// A compromised box can answer the panel-frame read with an arbitrarily large
// body. The server must never buffer more than the frame cap for one response:
// a chunked body with no content-length (or an understated header) has to be
// cut off mid-flight, not buffered whole and measured afterwards. These tests
// stream far more than the cap from a local stub and assert both the rejection
// and that the stub was not drained.
import { createServer, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "./config.ts";

const MB = 1024 * 1024;
const FRAME_CAP = 8 * MB;
// Far past the cap: loopback read-ahead can swallow a small body whole before
// the reader cancels, so proving the stub was not drained needs real distance.
const BODY_TOTAL = 96 * MB;

/** Stream head + `fillerTotal` bytes of "A" + tail in 64 KB chunks, one
 * macrotask per chunk, until done or the client goes away. The pacing models
 * a sender that cannot outrun the reader by the whole body on loopback, so a
 * cancelled read shows up as an early close. Resolves with the bytes handed
 * to the socket, so a test can prove the body was not drained. */
function streamBody(res: ServerResponse, { head = "", fillerTotal = 0, tail = "" } = {}): Promise<number> {
  return new Promise((resolve) => {
    let sent = 0;
    let dead = false;
    const abandon = () => {
      dead = true;
      resolve(sent);
    };
    res.on("close", abandon);
    res.on("error", abandon);
    const filler = Buffer.alloc(64 * 1024, 0x41);
    let remaining = fillerTotal;
    let headPending = Boolean(head);
    let tailPending = Boolean(tail);
    const pump = () => {
      if (dead) return;
      let piece: Buffer | string;
      if (headPending) {
        piece = head;
        headPending = false;
      } else if (remaining > 0) {
        piece = remaining >= filler.length ? filler : filler.subarray(0, remaining);
        remaining -= piece.length;
      } else if (tailPending) {
        piece = tail;
        tailPending = false;
      } else {
        res.end();
        resolve(sent);
        return;
      }
      const flushed = res.write(piece);
      sent += Buffer.byteLength(piece);
      if (flushed) setImmediate(pump);
      else res.once("drain", pump);
    };
    pump();
  });
}

describe("panel frame read caps what the server buffers", () => {
  let api: Server;
  let screenshotBox: typeof import("./box.ts").screenshotBox;
  const cfg: AppConfig = { box: { token: "box_test" } };
  let artifacts: (res: ServerResponse) => void = (res) => res.end();
  let files: (res: ServerResponse) => void = (res) => res.end();

  beforeAll(async () => {
    api = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://box.test");
      req.resume();
      req.on("end", () => {
        if (req.method === "POST" && url.pathname.endsWith("/commands")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ exitCode: 0, stdout: "captured", stderr: "" }));
        } else if (url.pathname === "/api/box/v1/boxes/bx_framecap/artifacts") {
          artifacts(res);
        } else if (url.pathname === "/api/box/v1/boxes/bx_framecap/files") {
          files(res);
        } else {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
        }
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const port = (api.address() as { port: number }).port;
    vi.stubEnv("OMB_BOX_API", `http://127.0.0.1:${port}/api/box/v1`);
    vi.resetModules();
    ({ screenshotBox } = await import("./box.ts"));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  });

  it("cuts off a chunked artifact body at the cap instead of buffering it whole", async () => {
    let sent: Promise<number> = Promise.resolve(0);
    artifacts = (res) => {
      // no content-length: chunked transfer sidesteps the header-only check
      res.writeHead(200, { "content-type": "image/jpeg" });
      sent = streamBody(res, { fillerTotal: BODY_TOTAL });
    };
    await expect(screenshotBox(cfg, "frame-bot", "bx_framecap")).rejects.toThrow("exceeds the 8 MB limit");
    const bytesSent = await sent;
    expect(bytesSent).toBeGreaterThan(0);
    // the stub could send 96 MB; a capped reader walks away near 8 MB, with
    // room for kernel and client read-ahead buffers on loopback
    expect(bytesSent).toBeLessThan(FRAME_CAP + 8 * MB);
  });

  it("caps the files-API fallback body before parsing its JSON envelope", async () => {
    let sent: Promise<number> = Promise.resolve(0);
    artifacts = (res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false }));
    };
    files = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      // valid JSON whose base64 content decodes far past the frame cap
      sent = streamBody(res, { head: '{"ok":true,"content":"', fillerTotal: BODY_TOTAL, tail: '"}' });
    };
    await expect(screenshotBox(cfg, "frame-bot", "bx_framecap")).rejects.toThrow("exceeds the 8 MB limit");
    const bytesSent = await sent;
    expect(bytesSent).toBeGreaterThan(0);
    // base64 inflates the cap by 4/3, so the capped read stops near 11 MB
    expect(bytesSent).toBeLessThan(2 * FRAME_CAP + 8 * MB);
  });
});
