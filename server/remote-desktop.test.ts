import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";

import { describe, expect, it } from "vitest";

import {
  framePointToDisplay, hostCuaCall, jpegSize, pointerInputSchema, remoteDesktopRoute, remoteFrame, remoteInput, remoteInputSchema,
  remotePointer, staleFrameReason, type CuaCall, type DisplayLayout, type SentFrame,
} from "./remote-desktop.ts";
import type { BotRecord } from "./store.ts";

/** The smallest JPEG header jpegSize reads: SOI, an APP0 segment, then SOF. */
function jpeg(width: number, height: number, sof = 0xc0): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xc4, 0x00, 0x04, 0, 0, // a DHT segment sits in the SOF marker range
    0xff, sof, 0x00, 0x11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ]);
}

const PRIMARY: DisplayLayout = { id: "primary", width: 2992, height: 1870, scale: 2, originX: 0, originY: 0 };

function recorder(apps = [{ pid: 7, active: false }, { pid: 42, active: true }]) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const call: CuaCall = async (tool, args) => {
    calls.push([tool, args]);
    return tool === "list_apps" ? { apps } : {};
  };
  return { calls, call };
}

describe("remoteInput", () => {
  it("clicks and scrolls at desktop coordinates", async () => {
    const { calls, call } = recorder();
    await remoteInput(call, remoteInputSchema.parse({ type: "click", x: 10, y: 20 }));
    await remoteInput(call, remoteInputSchema.parse({ type: "scroll", x: 1, y: 2, direction: "down" }));
    expect(calls).toEqual([
      ["click", { target: { kind: "desktop", display_id: "primary" }, x: 10, y: 20, button: "left", count: 1 }],
      ["scroll", { target: { kind: "desktop", display_id: "primary" }, x: 1, y: 2, direction: "down", amount: 3 }],
    ]);
  });

  it("types and presses keys into the frontmost app", async () => {
    const { calls, call } = recorder();
    await remoteInput(call, remoteInputSchema.parse({ type: "type", text: "hello" }));
    await remoteInput(call, remoteInputSchema.parse({ type: "key", key: "return", modifiers: ["cmd"] }));
    expect(calls.filter(([tool]) => tool !== "list_apps")).toEqual([
      ["type_text", { pid: 42, text: "hello" }],
      ["press_key", { pid: 42, key: "return", modifiers: ["cmd"] }],
    ]);
  });

  it("refuses typing when no app is in front", async () => {
    const { call } = recorder([{ pid: 7, active: false }]);
    await expect(remoteInput(call, { type: "type", text: "x" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("remoteInputSchema", () => {
  it("rejects anything outside the four input kinds and their limits", () => {
    for (const bad of [
      { type: "exec", command: "rm -rf /" },
      { type: "click", x: -1, y: 0 },
      { type: "click", x: Number.NaN, y: 0 },
      { type: "key", key: "return; rm" },
      { type: "key", key: "a", modifiers: ["hyper"] },
      { type: "type", text: "" },
      { type: "type", text: "x".repeat(2_001) },
    ]) expect(remoteInputSchema.safeParse(bad).success).toBe(false);
  });
});

describe("remoteFrame", () => {
  it("returns a JPEG with the click space and its own pixel size, and leaves no file behind", async () => {
    let png = "";
    const call: CuaCall = async (_tool, _args, out) => {
      png = out!;
      await writeFile(png, "png");
      return { screenshot_width: 2992, screenshot_height: 1870, scale_factor: 2, display: "primary" };
    };
    const picture = jpeg(1600, 1000);
    const { frame, sent } = await remoteFrame(call, async (_input, output) => writeFile(output, picture));
    expect(frame).toEqual({
      image: `data:image/jpeg;base64,${picture.toString("base64")}`,
      width: 2992, height: 1870, frameWidth: 1600, frameHeight: 1000, display: "primary",
      platform: process.platform,
    });
    expect(sent).toEqual({ frameWidth: 1600, frameHeight: 1000, layout: PRIMARY });
    expect(existsSync(dirname(png))).toBe(false);
  });

  it("refuses a picture it cannot measure", async () => {
    const call: CuaCall = async (_tool, _args, out) => (await writeFile(out!, "png"), { screenshot_width: 10, screenshot_height: 10 });
    await expect(remoteFrame(call, async (_input, output) => writeFile(output, "jpg"))).rejects.toThrow(/unreadable/);
  });
});

describe("jpegSize", () => {
  it("reads baseline and progressive frames and skips segments in the SOF range that are not frames", () => {
    expect(jpegSize(jpeg(1600, 1000))).toEqual({ width: 1600, height: 1000 });
    expect(jpegSize(jpeg(800, 1600, 0xc2))).toEqual({ width: 800, height: 1600 });
    expect(jpegSize(Buffer.from("not a jpeg"))).toBeNull();
    expect(jpegSize(jpeg(10, 10).subarray(0, 24))).toBeNull();
  });
});

describe("framePointToDisplay", () => {
  it("maps a frame fraction to display pixels, and Retina pixels to points", () => {
    expect(framePointToDisplay(0.5, 0.25, PRIMARY)).toEqual({ display: "primary", x: 1496, y: 467, pointX: 748, pointY: 233.5 });
  });

  it("is independent of how far the frame was shrunk", () => {
    // 1600x1000 frame of a 2992x1870 display: the same (u, v) from either size lands on one pixel.
    const fromSmall = framePointToDisplay(400 / 1600, 250 / 1000, PRIMARY);
    const fromFull = framePointToDisplay(748 / 2992, 467.5 / 1870, PRIMARY);
    expect(fromSmall).toEqual(fromFull);
  });

  it("keeps the far edge on the display", () => {
    expect(framePointToDisplay(1, 1, PRIMARY)).toMatchObject({ x: 2991, y: 1869 });
    expect(framePointToDisplay(0, 0, PRIMARY)).toMatchObject({ x: 0, y: 0, pointX: 0, pointY: 0 });
  });

  it("places a second monitor by its origin and its own scale", () => {
    // A 1x external display to the left of and above the Retina primary.
    const left: DisplayLayout = { id: "2", width: 1920, height: 1080, scale: 1, originX: -1920, originY: -200 };
    expect(framePointToDisplay(0.5, 0.5, left)).toEqual({ display: "2", x: 960, y: 540, pointX: -960, pointY: 340 });
    // A Windows 150% display to the right of a 1512-point-wide primary.
    const right: DisplayLayout = { id: "3", width: 3840, height: 2160, scale: 1.5, originX: 1512, originY: 0 };
    expect(framePointToDisplay(0.25, 1, right)).toEqual({ display: "3", x: 960, y: 2159, pointX: 1512 + 640, pointY: 2159 / 1.5 });
  });
});

describe("staleFrameReason", () => {
  const sent: SentFrame = { frameWidth: 1600, frameHeight: 1000, layout: PRIMARY };
  const event = (patch: Record<string, unknown> = {}) =>
    pointerInputSchema.parse({ type: "pointer", action: "tap", u: 0.5, v: 0.5, frameWidth: 1600, frameHeight: 1000, ...patch });

  it("accepts the frame the host last sent, with or without the display echoed", () => {
    expect(staleFrameReason(event(), sent)).toBeNull();
    expect(staleFrameReason(event({ display: "primary" }), sent)).toBeNull();
  });

  it("rejects a changed frame size, another display, or no frame at all", () => {
    expect(staleFrameReason(event({ frameWidth: 1599 }), sent)).toMatch(/changed/);
    expect(staleFrameReason(event({ frameHeight: 1200 }), sent)).toMatch(/changed/);
    expect(staleFrameReason(event({ display: "2" }), sent)).toMatch(/another display/);
    expect(staleFrameReason(event(), undefined)).toMatch(/No frame/);
  });
});

describe("pointerInputSchema", () => {
  it("rejects points off the frame, junk sizes and incomplete gestures", () => {
    const base = { type: "pointer", u: 0.5, v: 0.5, frameWidth: 1600, frameHeight: 1000 };
    for (const bad of [
      { ...base, action: "move" },
      { ...base, action: "tap", u: 1.01 },
      { ...base, action: "tap", v: -0.1 },
      { ...base, action: "tap", frameWidth: 0 },
      { ...base, action: "tap", frameHeight: 10.5 },
      { ...base, action: "drag", toU: 0.2 },
      { ...base, action: "scroll" },
      { ...base, action: "scroll", direction: "down", amount: 21 },
    ]) expect(pointerInputSchema.safeParse(bad).success).toBe(false);
  });
});

describe("remotePointer", () => {
  it("taps, double-taps, right-clicks, drags and scrolls at display pixels", async () => {
    const { calls, call } = recorder();
    const base = { type: "pointer", u: 0.5, v: 0.5, frameWidth: 1600, frameHeight: 1000 };
    for (const event of [
      { ...base, action: "tap" },
      { ...base, action: "doubleTap" },
      { ...base, action: "secondaryTap" },
      { ...base, action: "drag", toU: 0.25, toV: 0.75 },
      { ...base, action: "scroll", direction: "down" },
    ]) await remotePointer(call, pointerInputSchema.parse(event), PRIMARY);
    const target = { kind: "desktop", display_id: "primary" };
    expect(calls).toEqual([
      ["click", { target, x: 1496, y: 935, button: "left", count: 1 }],
      ["click", { target, x: 1496, y: 935, button: "left", count: 2 }],
      ["click", { target, x: 1496, y: 935, button: "right", count: 1 }],
      ["drag", { target, from_x: 1496, from_y: 935, to_x: 748, to_y: 1402 }],
      ["scroll", { target, x: 1496, y: 935, direction: "down", amount: 3 }],
    ]);
  });
});

describe("hostCuaCall", () => {
  it("requires the driver's socket", () => {
    expect(() => hostCuaCall({ command: "/x", args: ["mcp"], env: {}, platform: "darwin", scope: "local-computer" })).toThrow(/socket/);
  });
});

describe("remoteDesktopRoute", () => {
  async function post(path: string, body: unknown, opts: { held?: boolean; surface?: string; frames?: Map<string, SentFrame> } = {}) {
    const { calls, call } = recorder();
    const server = createServer(async (req, res) => {
      const handled = await remoteDesktopRoute(req.url!, req.method!, req, res, {
        store: { bot: (id) => (id === "b1" ? ({ id, threadId: "t" } as BotRecord) : null) },
        surface: async () => opts.surface ?? "local",
        controlHeld: () => opts.held ?? false,
        platform: "darwin",
        cua: () => call,
        frames: opts.frames ?? new Map(),
      });
      if (!handled) res.writeHead(418).end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => null), calls };
    } finally {
      server.close();
    }
  }

  it("needs Take control before any input reaches the Mac", async () => {
    const refused = await post("/api/bots/b1/computer/remote-input", { type: "click", x: 1, y: 1 });
    expect(refused.status).toBe(409);
    expect(refused.calls).toEqual([]);
    const allowed = await post("/api/bots/b1/computer/remote-input", { type: "click", x: 1, y: 1 }, { held: true });
    expect(allowed.status).toBe(200);
    expect(allowed.calls.map(([tool]) => tool)).toEqual(["click"]);
  });

  it("only drives This Mac, refuses junk, and ignores other paths", async () => {
    expect((await post("/api/bots/b1/computer/remote-input", { type: "click", x: 1, y: 1 }, { held: true, surface: "vm" })).status).toBe(409);
    expect((await post("/api/bots/b1/computer/remote-input", { type: "exec" }, { held: true })).status).toBe(400);
    expect((await post("/api/bots/nope/computer/remote-frame", {})).status).toBe(404);
    expect((await post("/api/bots/b1/computer/control", {})).status).toBe(418);
  });

  it("maps a pointer event only against the frame it last sent for that bot", async () => {
    const frames = new Map<string, SentFrame>();
    const tap = { type: "pointer", action: "tap", u: 0.5, v: 0.5, frameWidth: 1600, frameHeight: 1000 };
    const none = await post("/api/bots/b1/computer/remote-input", tap, { held: true, frames });
    expect(none).toMatchObject({ status: 409, body: { code: "stale-frame" }, calls: [] });

    frames.set("b1", { frameWidth: 1600, frameHeight: 1000, layout: PRIMARY });
    const stale = await post("/api/bots/b1/computer/remote-input", { ...tap, frameWidth: 1280, frameHeight: 800 }, { held: true, frames });
    expect(stale).toMatchObject({ status: 409, body: { code: "stale-frame" }, calls: [] });

    const unheld = await post("/api/bots/b1/computer/remote-input", tap, { frames });
    expect(unheld).toMatchObject({ status: 409, calls: [] });

    const landed = await post("/api/bots/b1/computer/remote-input", tap, { held: true, frames });
    expect(landed.status).toBe(200);
    expect(landed.calls).toEqual([["click", { target: { kind: "desktop", display_id: "primary" }, x: 1496, y: 935, button: "left", count: 1 }]]);

    expect((await post("/api/bots/b1/computer/remote-input", { ...tap, u: 2 }, { held: true, frames })).status).toBe(400);
  });
});
