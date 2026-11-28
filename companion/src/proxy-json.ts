// Companion JSON bodies: bounded request reads, and compressed responses.
// Atomic Engineering, 2026-10-28. Tested in proxy-response.test.ts.
import type { IncomingMessage, ServerResponse } from "node:http";
import { gzip } from "node:zlib";

/** True when the device listed gzip without refusing it (`gzip;q=0`). */
export const acceptsGzip = (header: string | string[] | undefined): boolean =>
  String(header ?? "")
    .split(",")
    .some((part) => {
      const [name, ...params] = part.trim().toLowerCase().split(";");
      return name === "gzip" && !params.some((p) => /^\s*q\s*=\s*0(\.0*)?\s*$/.test(p));
    });

export function sendProxyJson(
  res: ServerResponse,
  status: number,
  headers: IncomingMessage["headers"],
  text: string,
  acceptEncoding: string | string[] | undefined,
): void {
  const send = (body: string | Buffer, extra: Record<string, string> = {}): void => {
    if (res.destroyed) return;
    res.writeHead(status, { ...headers, ...extra, "content-length": Buffer.byteLength(body) });
    res.end(body);
  };
  // URLSession inflates transparently. Small bodies do not justify gzip overhead.
  if (Buffer.byteLength(text) < 1024 || !acceptsGzip(acceptEncoding)) {
    send(text);
    return;
  }
  gzip(text, (error, zipped) => {
    if (error) send(text);
    else send(zipped, { "content-encoding": "gzip", vary: "Authorization, Accept-Encoding" });
  });
}

/** Read a JSON body, bounded. An unbounded read on an unauthenticated route
 * is a way to be memory-exhausted by anyone who can reach the port. */
export const readJson = (req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> =>
  readRaw(req, limit).then((raw) => {
    const text = raw.toString("utf8").trim();
    if (!text) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("invalid JSON body");
    }
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  });

export const readRaw = (req: IncomingMessage, limit: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
