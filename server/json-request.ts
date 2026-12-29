import type { IncomingMessage } from "node:http";

/** Whether the body is declared as JSON. A form on another local page can post without a preflight, but not as JSON. */
export function isJsonRequest(req: Pick<IncomingMessage, "headers">): boolean {
  return String(req.headers["content-type"] ?? "").split(";", 1)[0]!.trim().toLowerCase() === "application/json";
}
