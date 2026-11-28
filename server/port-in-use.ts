import { connect } from "node:net";

/** True when anything accepts TCP on 127.0.0.1:port, not just an Atomic server. */
export function portInUse(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(1000);
    socket.once("connect", () => { socket.destroy(); done(true); });
    socket.once("timeout", () => { socket.destroy(); done(false); });
    socket.once("error", () => done(false));
  });
}

/** The server binds port and port + 1 (webhooks); report the first busy one. */
export async function reportBusyPort(port: number, dataDirFlag: string): Promise<boolean> {
  for (const candidate of [port, Number(process.env.OMB_WEBHOOK_PORT || port + 1)]) {
    if (!(await portInUse(candidate))) continue;
    console.error(`Port ${candidate} is already in use by another app. Choose a free port, for example: chibi start --port ${port + 20}${dataDirFlag}`);
    return true;
  }
  return false;
}
