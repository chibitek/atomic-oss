// Runs an instant plan on This computer through Cua Driver, using the same
// input mapping the phone's remote control uses (server/remote-desktop.ts), so
// Atomic Live adds no second input path. Between steps it waits for the screen to
// change (reported by the desktop app's change-gated sampler) instead of a
// fixed sleep, with a short cap so a step that changes nothing still moves on.
import { remoteInput, type CuaCall, type RemoteInput } from "../remote-desktop.ts";
import type { AtomicLiveModifier, AtomicLiveStep } from "./instant-commands.ts";

export interface ScreenInfo {
  /** Primary display size in pixels: the space Cua Driver's desktop target takes. */
  width: number;
  height: number;
}

export interface ExecuteOptions {
  platform: string;
  screen?: ScreenInfo | null;
  /** Resolves true when the screen changed after "since", false on timeout. */
  waitForChange?: (sinceMs: number, timeoutMs: number) => Promise<boolean>;
  now?: () => number;
}

/** How long one step may wait for the screen to react before the next runs. */
export const STEP_SETTLE_MS = 900;

/** Cua Driver names Alt "option" on every platform. */
function modifiersFor(modifiers: readonly AtomicLiveModifier[]): Array<"cmd" | "shift" | "option" | "ctrl"> {
  return modifiers.map((modifier) => modifier);
}

export function stepInput(step: AtomicLiveStep, screen?: ScreenInfo | null): RemoteInput {
  switch (step.type) {
    case "click":
      return { type: "click", x: Math.round(step.x), y: Math.round(step.y), button: step.button ?? "left", count: step.count ?? 1 };
    case "open-app":
      throw new Error("open-app runs through launch_app and bring_to_front");
    case "type":
      return { type: "type", text: step.text };
    case "key":
      return { type: "key", key: step.key, modifiers: modifiersFor(step.modifiers) };
    case "scroll": {
      if (!screen || !(screen.width > 0) || !(screen.height > 0)) {
        throw Object.assign(new Error("Atomic Live does not know this screen's size yet; try again in a moment"), { status: 409 });
      }
      return {
        type: "scroll",
        x: Math.floor(screen.width / 2),
        y: Math.floor(screen.height / 2),
        direction: step.direction,
        amount: Math.min(Math.max(Math.round(step.amount), 1), 20),
      };
    }
  }
}

type Json = Record<string, unknown>;
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Cua Driver answers are either the tool's fields or wrapped with structuredContent; read both. */
function fields(out: unknown): Json {
  if (!out || typeof out !== "object") return {};
  const record = out as Json;
  const inner = record.structuredContent;
  return inner && typeof inner === "object" ? { ...record, ...(inner as Json) } : record;
}

function windowIdOf(list: unknown, pid: number): number | null {
  const windows = Array.isArray(list) ? (list as Json[]) : [];
  const mine = windows.filter((win) => num(win.pid) === pid || win.pid === undefined);
  const best = mine.find((win) => win.on_screen !== false && win.is_on_screen !== false) ?? mine[0];
  return best ? num(best.window_id) : null;
}

/** Open an app and put it in front in one step. Cua Driver's launch_app keeps the app in the background,
 * so the window is raised explicitly once it exists (instead of typing into Spotlight and hoping). */
export async function openApp(call: CuaCall, app: string): Promise<void> {
  const launched = fields(await call("launch_app", { name: app }));
  const pid = num(launched.pid);
  if (pid === null) throw Object.assign(new Error("Atomic Live could not open " + app), { status: 409 });
  let windowId = windowIdOf(launched.windows, pid);
  for (let attempt = 0; windowId === null && attempt < 8; attempt++) {
    await sleep(250);
    windowId = windowIdOf(fields(await call("list_windows", { pid, on_screen_only: true })).windows, pid);
  }
  await call("bring_to_front", windowId === null ? { pid } : { pid, window_id: windowId });
}

export async function executeSteps(call: CuaCall, steps: readonly AtomicLiveStep[], options: ExecuteOptions): Promise<void> {
  const now = options.now ?? Date.now;
  for (let index = 0; index < steps.length; index++) {
    const startedAt = now();
    const step = steps[index];
    if (step.type === "open-app") await openApp(call, step.app);
    else await remoteInput(call, stepInput(step, options.screen));
    if (index < steps.length - 1 && options.waitForChange) {
      await options.waitForChange(startedAt, STEP_SETTLE_MS);
    }
  }
}
