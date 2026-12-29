// This Mac from the phone: a picture of the whole screen, and taps, keys and
// typing sent back through the same Cua Driver the bots already use. No VNC
// server and no second sign-in. The gates are the companion's per-device
// remote desktop capability and the person's Take control, which pauses the
// bot so a tap never races its next action.
//
// ponytail: one still frame per request (about 1 per second on a Retina Mac).
// A streamed video path is the upgrade if watching motion ever matters.
import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { credentialFreeEnv } from "./child-env.ts";
import { json, readBody } from "./harness/http.ts";
import { readCuaConnection, readCuaUnavailableReason, type LocalComputerConnection } from "./local-computer.ts";
import type { BotRecord, Store } from "./store.ts";

const run = promisify(execFile);
const coordinate = z.number().finite().min(0).max(100_000);
const key = z.string().regex(/^[a-z0-9]{1,12}$/i);
const DESKTOP = { kind: "desktop", display_id: "primary" } as const;

export const remoteInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    x: coordinate,
    y: coordinate,
    button: z.enum(["left", "right"]).default("left"),
    count: z.number().int().min(1).max(2).default(1),
  }),
  z.object({ type: z.literal("type"), text: z.string().min(1).max(2_000) }),
  z.object({
    type: z.literal("key"),
    key,
    modifiers: z.array(z.enum(["cmd", "shift", "option", "ctrl"])).max(4).default([]),
  }),
  z.object({
    type: z.literal("scroll"),
    x: coordinate,
    y: coordinate,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(20).default(3),
  }),
]);
export type RemoteInput = z.infer<typeof remoteInputSchema>;

// Pointer events in frame space (docs/computer-pointer-contract.md). The phone
// sends where on the picture the person touched; the host owns the way back
// to the display, because only the host knows what it captured and shrank.
const unit = z.number().finite().min(0).max(1);
const frameSide = z.number().int().min(1).max(20_000);
const pointerBase = {
  type: z.literal("pointer"),
  u: unit,
  v: unit,
  frameWidth: frameSide,
  frameHeight: frameSide,
  display: z.string().min(1).max(64).optional(),
};
export const pointerInputSchema = z.discriminatedUnion("action", [
  z.object({ ...pointerBase, action: z.enum(["tap", "doubleTap", "secondaryTap"]) }),
  z.object({ ...pointerBase, action: z.literal("drag"), toU: unit, toV: unit }),
  z.object({
    ...pointerBase,
    action: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(20).default(3),
  }),
]);
export type PointerInput = z.infer<typeof pointerInputSchema>;

/** One monitor as the host sees it. `width`/`height` are its true pixels;
 * `originX`/`originY` place it in the OS's global desktop in points, and
 * `scale` is pixels per point (2 on Retina, 1.25/1.5 under Windows DPI). */
export interface DisplayLayout {
  id: string;
  width: number;
  height: number;
  scale: number;
  originX: number;
  originY: number;
}

/** What the host last sent the phone for one display: the picture's pixel
 * size and the monitor it was captured from. */
export interface SentFrame {
  frameWidth: number;
  frameHeight: number;
  layout: DisplayLayout;
}

/** A frame point back on the monitor: `x`/`y` in that display's pixels
 * (the space Cua Driver's desktop target takes), `pointX`/`pointY` in global
 * points (the space CGEvent, Windows SendInput and X11 take). */
export interface DisplayPoint {
  display: string;
  x: number;
  y: number;
  pointX: number;
  pointY: number;
}

/** Null when the event was aimed at the frame the host last sent, else why
 * not. A different size means the resolution, monitor or shrink changed
 * since the phone's picture, so a mapped point would land somewhere else. */
export function staleFrameReason(event: PointerInput, sent: SentFrame | undefined): string | null {
  if (!sent) return "No frame has been sent for this computer yet; wait for the next picture";
  if (event.display !== undefined && event.display !== sent.layout.id) return "That picture is from another display; wait for the next one";
  if (event.frameWidth !== sent.frameWidth || event.frameHeight !== sent.frameHeight) {
    return "The screen changed since that picture; wait for the next one";
  }
  return null;
}

/** The capture shrink is uniform, so (u, v) over the frame is the same
 * fraction of the display: no need to undo the JPEG size, only to land on
 * a real pixel (u = 1 is the far edge, not one past it). */
export function framePointToDisplay(u: number, v: number, layout: DisplayLayout): DisplayPoint {
  const x = Math.min(Math.floor(u * layout.width), layout.width - 1);
  const y = Math.min(Math.floor(v * layout.height), layout.height - 1);
  return { display: layout.id, x, y, pointX: layout.originX + x / layout.scale, pointY: layout.originY + y / layout.scale };
}

/** Pointer events through Cua Driver's desktop target, which takes display
 * pixels and does the point and scale conversion itself. It addresses the
 * primary display only in this release, which is all remoteFrame captures.
 * Windows and Linux plug in here: the same driver ships for both, so the
 * work there is lifting the darwin gate in remoteDesktopRoute and checking
 * its desktop target on each; a backend that wants global points uses
 * pointX/pointY instead. */
export async function remotePointer(call: CuaCall, event: PointerInput, layout: DisplayLayout): Promise<void> {
  const at = framePointToDisplay(event.u, event.v, layout);
  const target = { kind: "desktop", display_id: at.display };
  switch (event.action) {
    case "tap":
    case "doubleTap":
    case "secondaryTap":
      await call("click", {
        target, x: at.x, y: at.y,
        button: event.action === "secondaryTap" ? "right" : "left",
        count: event.action === "doubleTap" ? 2 : 1,
      });
      return;
    case "drag": {
      const to = framePointToDisplay(event.toU, event.toV, layout);
      await call("drag", { target, from_x: at.x, from_y: at.y, to_x: to.x, to_y: to.y });
      return;
    }
    case "scroll":
      await call("scroll", { target, x: at.x, y: at.y, direction: event.direction, amount: event.amount });
      return;
  }
}

/** One `cua-driver call`. Returns the tool's JSON output. */
export type CuaCall = (tool: string, args: Record<string, unknown>, screenshotOut?: string) => Promise<unknown>;

export function hostCuaCall(connection: LocalComputerConnection): CuaCall {
  const socket = connection.args[connection.args.indexOf("--socket") + 1];
  if (!connection.args.includes("--socket") || !socket) throw new Error("Cua Driver has no socket for this computer");
  return async (tool, args, screenshotOut) => {
    const { stdout } = await run(
      connection.command,
      ["call", tool, JSON.stringify(args), "--socket", socket, ...(screenshotOut ? ["--screenshot-out-file", screenshotOut] : [])],
      { env: credentialFreeEnv(process.env, connection.env), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return JSON.parse(stdout);
  };
}

export interface RemoteFrame {
  image: string;
  /** The coordinate space absolute `click`/`scroll` input uses. */
  width: number;
  height: number;
  /** The picture's own pixel size and display, which a pointer event echoes. */
  frameWidth: number;
  frameHeight: number;
  display: string;
  /** The host's `process.platform`, so the phone maps Cmd or Ctrl shortcuts. */
  platform: NodeJS.Platform;
}

/** The whole primary display. `width`/`height` are the coordinate space
 * clicks use; the image itself is a smaller JPEG to keep it phone-sized. */
export async function remoteFrame(call: CuaCall, shrink = sipsJpeg): Promise<{ frame: RemoteFrame; sent: SentFrame }> {
  const dir = await mkdtemp(join(tmpdir(), "atomic-remote-"));
  try {
    const png = join(dir, "screen.png");
    const state = z.object({
      screenshot_width: z.number().int().positive(),
      screenshot_height: z.number().int().positive(),
      scale_factor: z.number().positive().optional(),
      display: z.string().min(1).optional(),
    }).parse(await call("get_desktop_state", {}, png));
    const jpeg = join(dir, "screen.jpg");
    await shrink(png, jpeg);
    const bytes = await readFile(jpeg);
    const size = jpegSize(bytes);
    if (!size) throw new Error("The screen picture came back unreadable");
    const layout: DisplayLayout = {
      id: state.display ?? "primary",
      width: state.screenshot_width,
      height: state.screenshot_height,
      scale: state.scale_factor ?? 1,
      originX: 0,
      originY: 0,
    };
    return {
      frame: {
        image: `data:image/jpeg;base64,${bytes.toString("base64")}`,
        width: layout.width,
        height: layout.height,
        frameWidth: size.width,
        frameHeight: size.height,
        display: layout.id,
        platform: process.platform,
      },
      sent: { frameWidth: size.width, frameHeight: size.height, layout },
    };
  } finally {
    // The picture is the person's screen: never leave it in a temp folder.
    await rm(dir, { recursive: true, force: true });
  }
}

/** Pixel size from a JPEG's start-of-frame marker, or null if it has none. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    // SOF0..SOF15, minus DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8] };
    }
    at += 2 + length;
  }
  return null;
}

async function sipsJpeg(input: string, output: string): Promise<void> {
  await run("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "60", "-Z", "1600", input, "--out", output], { timeout: 15_000 });
}

/** Keys and typing go to the frontmost app, the one the person last tapped. */
async function frontmostPid(call: CuaCall): Promise<number> {
  const { apps } = z.object({ apps: z.array(z.object({ pid: z.number().int().positive(), active: z.boolean().optional() }).passthrough()) })
    .parse(await call("list_apps", {}));
  const active = apps.find((app) => app.active);
  if (!active) throw Object.assign(new Error("No app is in front on this computer; tap a window first"), { status: 409 });
  return active.pid;
}

export async function remoteInput(call: CuaCall, input: RemoteInput): Promise<void> {
  switch (input.type) {
    case "click":
      await call("click", { target: DESKTOP, x: input.x, y: input.y, button: input.button, count: input.count });
      return;
    case "scroll":
      await call("scroll", { target: DESKTOP, x: input.x, y: input.y, direction: input.direction, amount: input.amount });
      return;
    case "type":
      await call("type_text", { pid: await frontmostPid(call), text: input.text });
      return;
    case "key":
      await call("press_key", { pid: await frontmostPid(call), key: input.key, modifiers: input.modifiers });
      return;
  }
}

/** `POST /api/bots/:id/computer/remote-frame|remote-input`. The companion
 * admits these only for a device with remote desktop access; input also needs
 * the person to hold Take control, which pauses the bot. */
export async function remoteDesktopRoute(
  path: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    store: Pick<Store, "bot">;
    surface: (bot: BotRecord, threadId?: string) => Promise<string>;
    controlHeld: (botId: string) => boolean;
    platform?: NodeJS.Platform;
    cua?: () => CuaCall | null;
    /** The last frame sent per bot, for pointer events. Defaults to a
     * process-wide map: the route is the only writer. */
    frames?: Map<string, SentFrame>;
  },
): Promise<boolean> {
  const m = path.match(/^\/api\/bots\/([\w-]+)\/computer\/remote-(frame|input)$/);
  if (!m || method !== "POST") return false;
  const reply = (status: number, body: unknown) => (json(res, status, body), true);
  const bot = deps.store.bot(m[1]);
  if (!bot) return reply(404, { error: "no such bot" });
  if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
    return reply(415, { error: "content-type must be application/json" });
  }
  // Windows and Linux: see remotePointer. Lifting this gate is the switch.
  if ((deps.platform ?? process.platform) !== "darwin" || await deps.surface(bot, bot.threadId) !== "local") {
    return reply(409, { error: "Phone remote control works for This Mac for now. Choose This Mac for this bot, or open the cloud desktop." });
  }
  const call = (deps.cua ?? hostCall)();
  if (!call) return reply(409, { error: readCuaUnavailableReason() ?? "CUA Driver is not ready on this computer" });
  res.setHeader("cache-control", "private, no-store");
  try {
    const frames = deps.frames ?? sentFrames;
    if (m[2] === "frame") {
      const { frame, sent } = await remoteFrame(call);
      frames.set(bot.id, sent);
      return reply(200, frame);
    }
    if (!deps.controlHeld(bot.id)) return reply(409, { error: "Take control before using this computer" });
    const body = await readBody(req);
    if ((body as { type?: unknown } | null)?.type === "pointer") {
      const event = pointerInputSchema.safeParse(body);
      if (!event.success) return reply(400, { error: "invalid pointer input" });
      const sent = frames.get(bot.id);
      const stale = staleFrameReason(event.data, sent);
      if (stale || !sent) return reply(409, { error: stale, code: "stale-frame" });
      await remotePointer(call, event.data, sent.layout);
      return reply(200, { ok: true });
    }
    const input = remoteInputSchema.safeParse(body);
    if (!input.success) return reply(400, { error: "invalid remote input" });
    await remoteInput(call, input.data);
    return reply(200, { ok: true });
  } catch (error) {
    if ((error as { status?: number }).status !== 409) throw error;
    return reply(409, { error: (error as Error).message });
  }
}

const sentFrames = new Map<string, SentFrame>();

function hostCall(): CuaCall | null {
  const connection = readCuaConnection();
  return connection ? hostCuaCall(connection) : null;
}
