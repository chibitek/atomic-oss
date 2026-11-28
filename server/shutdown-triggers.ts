import type { UtilityParentPort } from "../shared/desktop-private-port.ts";

/** Must match UTILITY_SERVER_SHUTDOWN_MESSAGE in electron/utility-server-stop.mjs. */
export const PARENT_SHUTDOWN_MESSAGE = "openmausbot:shutdown";

interface SignalSource {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

export function isParentShutdownMessage(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) &&
    (raw as { type?: unknown }).type === PARENT_SHUTDOWN_MESSAGE;
}

/** Every way the server is asked to stop runs the same shutdown. Signals
 * cover POSIX and Ctrl+C. The desktop also asks over its private parent port
 * because Windows ends a child without delivering any signal, which would
 * skip the cleanup that stops engine process trees. */
export function installShutdownTriggers(
  signals: SignalSource,
  port: UtilityParentPort | undefined,
  shutdown: () => void,
): void {
  for (const signal of ["SIGINT", "SIGTERM"] as const) signals.on(signal, shutdown);
  port?.on("message", (event) => {
    if (isParentShutdownMessage(event?.data)) shutdown();
  });
}
