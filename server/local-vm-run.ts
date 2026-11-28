import type { Runtime } from "./container-computer.ts";

/** The Local VM launch with the viewer password moved out of argv, which any
 * local user can read through `ps`. Docker and Podman resolve a bare `-e NAME`
 * from the client's own environment. Apple container keeps the inline form:
 * its CLI is not known to do the same. */
export function viewerSecretToEnv(runtime: Runtime, args: string[]): { args: string[]; env?: Record<string, string> } {
  const at = args.findIndex((arg, index) => arg.startsWith("VNC_PW=") && args[index - 1] === "-e");
  if (runtime === "container" || at < 0) return { args };
  return { args: args.with(at, "VNC_PW"), env: { VNC_PW: args[at]!.slice("VNC_PW=".length) } };
}
