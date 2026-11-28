// HTTP plumbing shared by server/index.ts and the route modules under
// server/routes/. Pure helpers only: nothing here reads harness state, so a
// route module can import them directly.
import type { IncomingMessage, ServerResponse } from "node:http";

const jsonHooks = new WeakMap<ServerResponse, (body: unknown) => unknown>();
const parsedBodies = new WeakMap<IncomingMessage, unknown>();

/** Pass every JSON body sent on this response through `hook` first (it may
 * return a narrowed copy). Set once a request is authenticated: index.ts
 * narrows what a member is sent and notes what an admin change answered.
 * Hooks added later run after earlier ones. */
export function onJsonBody(res: ServerResponse, hook: (body: unknown) => unknown): void {
  const previous = jsonHooks.get(res);
  jsonHooks.set(res, previous ? (body) => hook(previous(body)) : hook);
}

/** The JSON body readBody parsed for this request, if it read one. */
export function parsedBodyOf(req: IncomingMessage): unknown {
  return parsedBodies.get(req);
}

export function json(res: ServerResponse, status: number, body: unknown) {
  const hook = jsonHooks.get(res);
  const data = JSON.stringify(hook ? hook(body) : body);
  res.writeHead(status, { "content-type": "application/json", "x-content-type-options": "nosniff" });
  res.end(data);
}

/** Headers for a file of the built UI. SAMEORIGIN rather than DENY because
 * the app frames its own handbook page; no other site may frame it. */
export function staticHeaders(contentType: string): Record<string, string> {
  return {
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    "x-frame-options": "SAMEORIGIN",
    "referrer-policy": "no-referrer",
  };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isJsonContentType(value: string | string[] | undefined): boolean {
  const type = firstHeader(value)?.split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || /^application\/[\w.-]+\+json$/.test(type);
}

/** The port an authority names, with the scheme defaults folded to "". */
function explicitPort(authority: string): string {
  const port = new URL(authority.includes("://") ? authority : `http://${authority}`).port;
  return port === "80" || port === "443" ? "" : port;
}

/** True when a browser says this state-changing request was started by a
 * page of another site, or of this site on another port (an unrelated dev
 * server on localhost). Browsers always send Sec-Fetch-Site and a page
 * cannot forge it; CLIs and native clients send none and are unaffected.
 * The app itself is always same-origin, whichever port or proxy serves it. */
export function crossSiteMutation(req: IncomingMessage): boolean {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes((req.method ?? "GET").toUpperCase())) return false;
  const site = firstHeader(req.headers["sec-fetch-site"])?.trim().toLowerCase();
  if (site === "cross-site") return true;
  if (site !== "same-site") return false;
  try {
    return explicitPort(firstHeader(req.headers.origin) ?? "") !== explicitPort(firstHeader(req.headers.host) ?? "");
  } catch {
    return true;
  }
}

export function readBody(req: IncomingMessage, limit = 1_000_000): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = "";
    let bytes = 0;
    let done = false;
    const fail = (status: number, msg: string) => {
      if (done) return;
      done = true;
      const err = Object.assign(new Error(msg), { status });
      reject(err);
    };
    req.on("data", (c) => {
      if (done) return;
      bytes += typeof c === "string" ? Buffer.byteLength(c) : c.length;
      if (bytes > limit) {
        // Keep draining the socket, but stop retaining attacker-controlled
        // bytes. Destroying the request here prevents the caller from
        // receiving the useful 413 response.
        return fail(413, "body too large");
      }
      data += c;
    });
    req.on("end", () => {
      if (done) return;
      // A page on another origin can send text/plain or form bodies with no
      // preflight; JSON needs one, so only JSON may carry a body in.
      if (data && !isJsonContentType(req.headers?.["content-type"])) return fail(415, "content-type must be application/json");
      let body: any;
      try {
        body = data ? JSON.parse(data) : {};
      } catch {
        return fail(400, "invalid JSON body");
      }
      done = true;
      parsedBodies.set(req, body);
      resolve(body);
    });
    req.on("error", (e) => fail(400, e instanceof Error ? e.message : String(e)));
  });
}
