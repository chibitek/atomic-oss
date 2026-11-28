import { describe, expect, it } from "vitest";

import { DeviceRouteRegistry, pickApprovalRoute } from "./device-routing.ts";

describe("pickApprovalRoute", () => {
  it("picks the desktop when a desktop stream is live", () => {
    expect(pickApprovalRoute({ desktop: 1, phone: 1 })).toEqual({ device: "desktop", live: true });
  });

  it("picks the phone when the desktop stream is dead", () => {
    expect(pickApprovalRoute({ desktop: 0, phone: 1 })).toEqual({ device: "phone", live: true });
  });

  it("routes to the phone, not live, when nothing is connected", () => {
    expect(pickApprovalRoute({ desktop: 0, phone: 0 })).toEqual({ device: "phone", live: false });
  });
});

describe("DeviceRouteRegistry", () => {
  it("follows streams opening and closing", () => {
    const registry = new DeviceRouteRegistry();
    expect(registry.route()).toEqual({ device: "phone", live: false });
    registry.streamOpened("session");
    expect(registry.route()).toEqual({ device: "phone", live: true });
    registry.streamOpened("loopback");
    expect(registry.route()).toEqual({ device: "desktop", live: true });
    registry.streamClosed("loopback");
    expect(registry.route()).toEqual({ device: "phone", live: true });
    registry.streamClosed("session");
    expect(registry.route()).toEqual({ device: "phone", live: false });
  });

  it("never goes negative on a double close", () => {
    const registry = new DeviceRouteRegistry();
    registry.streamClosed("loopback");
    expect(registry.counts()).toEqual({ desktop: 0, phone: 0 });
  });

  it("ignores non-user stream kinds", () => {
    const registry = new DeviceRouteRegistry();
    registry.streamOpened("assistant");
    expect(registry.route()).toEqual({ device: "phone", live: false });
  });
});
