// Open terminal streams per device, so revoking the device or turning its
// terminal access off cuts a shell the phone is already watching.
import type { IncomingMessage, ServerResponse } from "node:http";

export class TerminalStreams {
  private readonly byDevice = new Map<string, Set<() => void>>();

  /** A terminal stream is small frames that matter now: send the headers at
   * once and do not let Nagle hold keystroke echoes back. */
  track(deviceId: string | undefined, harness: IncomingMessage, res: ServerResponse): void {
    res.flushHeaders?.();
    res.socket?.setNoDelay(true);
    res.socket?.setKeepAlive(true, 30_000);
    if (!deviceId) return;
    const streams = this.byDevice.get(deviceId) ?? new Set<() => void>();
    this.byDevice.set(deviceId, streams);
    const cut = () => {
      harness.destroy();
      res.destroy();
    };
    streams.add(cut);
    res.on("close", () => {
      streams.delete(cut);
      if (!streams.size) this.byDevice.delete(deviceId);
    });
  }

  cut(deviceId: string): void {
    for (const cut of this.byDevice.get(deviceId) ?? []) cut();
  }
}
