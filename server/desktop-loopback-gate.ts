import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";

export const DESKTOP_OWNER_HEADER = "x-chibi-desktop-owner";
export const COMPANION_AUTH_HEADER = "x-openmausbot-companion-auth";

export const DESKTOP_WRITE_REFUSAL = "forbidden: this change must come from the desktop app or a paired device";
export const DESKTOP_READ_REFUSAL = "forbidden: reading this needs the desktop app, a paired device or a connected assistant";

export function secureTokenMatch(actual: string | undefined, expected: string): boolean {
  if (!actual || !expected) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Routes with an authorization of their own: agent integrations carry a
 * high-entropy per-turn capability the handler checks, and a pairing-code
 * exchange is authorized by possession of the one-time code. */
function selfAuthorizedRoute(path: string): boolean {
  return path.startsWith("/api/internal/") ||
    path === "/api/testing/internal-capability" ||
    path === "/api/auth/pair" ||
    // The same exchange under the shape the companion apps send.
    path === "/api/pair";
}

/** What a process on this computer may still read with no credential. Every
 * bot's shell is such a process, so this holds nothing a bot should not see:
 * liveness (Electron's boot probe keys on its pid before any token exists),
 * the brand, and the two secret-free lists the `chibi` command prints
 * (paired devices, open pairing invitations: labels and times, never a code
 * or a token). */
const ANONYMOUS_READS: ReadonlySet<string> = new Set(["/api/health", "/api/brand", "/api/auth/sessions", "/api/auth/pairing"]);

/** The phone relay's own read (the workspace name it advertises), as opposed
 * to one it forwards for a paired phone, which also names that device. */
export function companionOwnRead(req: IncomingMessage, method: string, path: string, companionToken: string | undefined): boolean {
  return method.toUpperCase() === "GET" && path === "/api/config" &&
    header(req, "x-openmausbot-companion-device") === undefined &&
    secureTokenMatch(header(req, COMPANION_AUTH_HEADER), companionToken ?? "");
}

/** The packaged desktop's rule for a loopback request that carries no
 * session: why it is refused, or null. Electron adds the per-launch owner
 * capability to everything its own windows and main process send, so a
 * request without it comes from some other local process. That process may
 * neither change nor read the workspace. */
export function desktopLoopbackRefusal(
  req: IncomingMessage,
  method: string,
  path: string,
  tokens: { desktop: string; companion?: string },
): string | null {
  const upper = method.toUpperCase();
  if (upper === "OPTIONS" || selfAuthorizedRoute(path)) return null;
  if (secureTokenMatch(header(req, DESKTOP_OWNER_HEADER), tokens.desktop)) return null;
  if (upper !== "GET" && upper !== "HEAD") return DESKTOP_WRITE_REFUSAL;
  if (ANONYMOUS_READS.has(path) || companionOwnRead(req, upper, path, tokens.companion)) return null;
  return DESKTOP_READ_REFUSAL;
}
