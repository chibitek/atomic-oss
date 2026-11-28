// When a stopped Local VM may be started again instead of recreated
// (server/container-computer.ts owns everything else about the VM).
import type { ContainerComputerStatus } from "./container-computer.ts";

/** Whether a stopped Local VM can simply be started again, disk and all: the
 * container Atomic made, on the current image, with its safety limits intact.
 *
 * A stopped VM was once never started ("its desktop leaves a stale X lock on
 * stop"), so every restart of the Mac or of the container runtime left the
 * person at "remove and recreate it", losing whatever was installed inside.
 * The image's own start script removes that lock before the display starts
 * (start-vnc.sh: `rm -f /tmp/.X1-lock /tmp/.X11-unix/X1`), and a stopped VM
 * comes back with display, desktop and Cua Driver after a clean stop and
 * after a killed runtime alike (checked on driver-0.20.0-v6, 2026-11-11). If
 * a start ever does leave the desktop down, `statusProblem` says so. */
export function localVmStartableWhenStopped(
  status: ContainerComputerStatus,
): status is ContainerComputerStatus & { runtime: NonNullable<ContainerComputerStatus["runtime"]> } {
  return Boolean(status.runtime)
    && status.daemonUp === true
    && status.image === true
    && status.container === "stopped"
    && status.imageMatches === true
    && status.managed === true
    && status.network !== "unsafe"
    && status.security !== "unsafe"
    && status.persistence !== "unsafe";
}
