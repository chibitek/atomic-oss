// Device routing for approval requests (docs/specs/remote-approval/spec.md).
//
// The server tracks which user endpoint is live — the desktop's event
// stream or a paired phone's — and an approval request routes to the live
// user device. A remote session (no live desktop stream) routes to the
// phone automatically. It never broadcasts: the target is one device kind,
// picked here, and every client learns it from the stream's hello frame.

export type ApprovalDevice = "desktop" | "phone";

export interface DeviceLiveness {
  desktop: number;
  phone: number;
}

export interface ApprovalRoute {
  device: ApprovalDevice;
  /** False when nothing is connected: the card waits, deny-by-default. */
  live: boolean;
}

/** Where an approval goes. The desktop wins whenever it is live, so a
 * person sitting at the Mac is never interrupted on the phone; a remote
 * session routes to the phone; nothing live still answers "phone" with
 * live: false, so the ask is queued for the one device that can travel to
 * the person rather than broadcast. */
export function pickApprovalRoute(liveness: DeviceLiveness): ApprovalRoute {
  if (liveness.desktop > 0) return { device: "desktop", live: true };
  if (liveness.phone > 0) return { device: "phone", live: true };
  return { device: "phone", live: false };
}

/** The server's count of live user streams by device kind. Written by the
 * SSE route's add/remove, read when an approval is raised or a client
 * asks. Counts, never identities: routing is about which kind of device is
 * present, not who is watching. */
export class DeviceRouteRegistry {
  private liveness: DeviceLiveness = { desktop: 0, phone: 0 };

  /** A stream opened. `kind` is the connection's auth kind: loopback is
   * the desktop app on this machine; a paired session is a phone. */
  streamOpened(kind: "loopback" | "session" | string): void {
    if (kind === "loopback") this.liveness.desktop += 1;
    else if (kind === "session") this.liveness.phone += 1;
  }

  streamClosed(kind: "loopback" | "session" | string): void {
    if (kind === "loopback") this.liveness.desktop = Math.max(0, this.liveness.desktop - 1);
    else if (kind === "session") this.liveness.phone = Math.max(0, this.liveness.phone - 1);
  }

  route(): ApprovalRoute {
    return pickApprovalRoute(this.liveness);
  }

  counts(): DeviceLiveness {
    return { ...this.liveness };
  }
}

/** End one stream: drop it from the fan-out set, end the response, and
 * tell approval routing the device went away. Every removal path goes
 * through here so the routing counts cannot drift from the stream set. */
export function removeStream<T extends { authKind: string; res: { end(): void } }>(clients: Set<T>, registry: DeviceRouteRegistry, client: T): void {
  if (!clients.delete(client)) return;
  registry.streamClosed(client.authKind);
  try {
    client.res.end();
  } catch {
    /* already gone */
  }
}
