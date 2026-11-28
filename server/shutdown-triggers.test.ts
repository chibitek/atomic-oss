import { describe, expect, it } from "vitest";
import { PARENT_SHUTDOWN_MESSAGE, installShutdownTriggers, isParentShutdownMessage } from "./shutdown-triggers.ts";
import { UTILITY_SERVER_SHUTDOWN_MESSAGE } from "../electron/utility-server-stop.mjs";

function fakes() {
  const signals = new Map<string, () => void>();
  const portListeners: Array<(event: { data?: object }) => void> = [];
  let calls = 0;
  return {
    signals,
    source: { on: (signal: "SIGINT" | "SIGTERM", listener: () => void) => { signals.set(signal, listener); } },
    port: {
      on: (_event: "message", listener: (event: { data?: object }) => void) => { portListeners.push(listener); },
      postMessage: () => {},
    },
    send: (data?: object) => { for (const listener of portListeners) listener({ data }); },
    shutdown: () => { calls += 1; },
    calls: () => calls,
  };
}

describe("installShutdownTriggers", () => {
  it("uses the message name the desktop sends", () => {
    expect(PARENT_SHUTDOWN_MESSAGE).toBe(UTILITY_SERVER_SHUTDOWN_MESSAGE);
  });

  it("runs the shutdown when the desktop asks over the parent port", () => {
    const f = fakes();
    installShutdownTriggers(f.source, f.port, f.shutdown);
    f.send({ type: PARENT_SHUTDOWN_MESSAGE });
    expect(f.calls()).toBe(1);
  });

  it("ignores every other parent message", () => {
    const f = fakes();
    installShutdownTriggers(f.source, f.port, f.shutdown);
    f.send({ type: "openmausbot:desktop-mutation-token" });
    f.send({ type: "shutdown" });
    f.send(undefined);
    f.send([PARENT_SHUTDOWN_MESSAGE]);
    expect(f.calls()).toBe(0);
    expect(isParentShutdownMessage(null)).toBe(false);
    expect(isParentShutdownMessage(PARENT_SHUTDOWN_MESSAGE)).toBe(false);
  });

  it("keeps SIGINT and SIGTERM on the same shutdown, with or without a parent port", () => {
    const f = fakes();
    installShutdownTriggers(f.source, undefined, f.shutdown);
    expect([...f.signals.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
    f.signals.get("SIGTERM")?.();
    f.signals.get("SIGINT")?.();
    expect(f.calls()).toBe(2);
  });
});
