// Atomic's fast Mac desktop tools. They sit beside Cua Driver's own tools in the
// local computer bridge (server/mcp-bridge.ts), so every engine that mounts This
// computer sees one crisp catalog and can act on the first turn.
//
// Why they exist: Cua Driver's launch_app deliberately opens an app in the
// BACKGROUND. A bot asked to "open Calculator" then needed extra turns to list
// windows, raise the app and check it. open_app does the whole job in one call:
// launch, bring to the front, wait until a real window is up, and return the
// pid + window_id that get_window_state takes next.
//
// Nothing here takes a shell string: every argument is validated and passed to
// the system tools as a separate argv entry, never through a shell. Secrets are
// never read. The bridge's who-is-driving gate and the Atomic Live safety rules
// (atomic-live/tool-policy.ts) run BEFORE any call reaches this file.
import { execFile } from "node:child_process";

export type RunResult = { code: number; stdout: string; stderr: string };
export type Run = (command: string, args: string[], options?: { timeoutMs?: number }) => Promise<RunResult>;

export const defaultRun: Run = (command, args, options) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: options?.timeoutMs ?? 8_000, maxBuffer: 2_000_000, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? error?.message ?? "") });
    });
  });

type Json = Record<string, unknown>;
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Json;
  annotations?: Json;
}
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Json;
  isError?: boolean;
}

// ---------------------------------------------------------------- schemas

const APP = { type: "string", minLength: 1, maxLength: 100, description: 'App name as shown in Finder, e.g. "Calculator" or "Google Chrome".' };
const BUNDLE = { type: "string", minLength: 3, maxLength: 150, description: 'Bundle id, e.g. "com.apple.calculator". Wins over app when both are given.' };
const PID = { type: "integer", minimum: 1, description: "Process id, from open_app, list_running_apps or list_windows." };
const TIMEOUT = (def: number, max: number) => ({ type: "integer", minimum: 200, maximum: max, default: def, description: "Longest wait in milliseconds." });

/** The new tools, in the order models should prefer them. */
export const VIRTUAL_TOOLS: ToolDef[] = [
  {
    name: "open_app",
    description:
      "Open a Mac app and show it. ONE call: launches it, brings it to the front, waits for its window, and returns pid + window_id ready for get_window_state. Use this instead of launch_app.",
    inputSchema: {
      type: "object",
      properties: {
        app: APP,
        bundle_id: BUNDLE,
        bring_to_front: { type: "boolean", default: true, description: "Raise it above other apps. Set false only to open it quietly." },
        wait_for_window: { type: "boolean", default: true, description: "Wait until it has a visible window before returning." },
        timeout_ms: TIMEOUT(5000, 20000),
      },
      anyOf: [{ required: ["app"] }, { required: ["bundle_id"] }],
      additionalProperties: false,
    },
    annotations: { title: "Open app", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "focus_app",
    description: "Bring a running app to the front (opens it if it is not running). Returns its pid and front window.",
    inputSchema: {
      type: "object",
      properties: { app: APP, bundle_id: BUNDLE, pid: PID, wait_for_window: { type: "boolean", default: true }, timeout_ms: TIMEOUT(4000, 20000) },
      anyOf: [{ required: ["app"] }, { required: ["bundle_id"] }, { required: ["pid"] }],
      additionalProperties: false,
    },
    annotations: { title: "Focus app", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "wait_for_window",
    description: "Wait until an app has a visible window (optionally whose title contains some text), then return it. Use after a click or open that takes time.",
    inputSchema: {
      type: "object",
      properties: {
        app: APP,
        bundle_id: BUNDLE,
        pid: PID,
        title_contains: { type: "string", maxLength: 200, description: "Case-insensitive part of the window title." },
        require_frontmost: { type: "boolean", default: false, description: "Also require the app to be the front app." },
        timeout_ms: TIMEOUT(8000, 30000),
      },
      anyOf: [{ required: ["app"] }, { required: ["bundle_id"] }, { required: ["pid"] }],
      additionalProperties: false,
    },
    annotations: { title: "Wait for window", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_running_apps",
    description: "List the apps running on this Mac (name, bundle_id, pid, frontmost, hidden). Visible apps only unless include_background is true.",
    inputSchema: {
      type: "object",
      properties: { include_background: { type: "boolean", default: false, description: "Also list menu-bar and background helpers." } },
      additionalProperties: false,
    },
    annotations: { title: "List running apps", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_frontmost_app",
    description: "Which app is in front right now, plus its front window (pid, window_id, title, bounds). Cheap; use it to confirm an action landed.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Frontmost app", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "open_url",
    description:
      "Open a web page (http/https) or a mailto: link in the user's real default browser or mail app on this Mac, and bring it to the front. Not the built-in browser.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 4, maxLength: 2000, description: "https://..., http://... or mailto:..." },
        app: { ...APP, description: 'Optional browser to use instead of the default, e.g. "Safari".' },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { title: "Open URL on this Mac", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "show_notification",
    description: "Show a macOS notification banner. Use to tell the user something finished.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 100 },
        message: { type: "string", minLength: 1, maxLength: 300 },
        subtitle: { type: "string", maxLength: 100 },
        sound: { type: "boolean", default: false, description: "Play the default notification sound." },
      },
      required: ["title", "message"],
      additionalProperties: false,
    },
    annotations: { title: "Show notification", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

/** Friendly names that forward to a Cua Driver tool. The driver still validates the arguments. */
export interface Alias {
  name: string;
  target: string;
  description: string;
  inputSchema: Json;
  /** Rewrites the caller's arguments into the target tool's arguments. */
  map?: (args: Json) => Json;
  annotations?: Json;
}
const WIN = { pid: PID, window_id: { type: "integer", minimum: 1, description: "Window id from open_app, list_windows or get_frontmost_app." } };
export const ALIASES: Alias[] = [
  {
    name: "focus_window",
    target: "bring_to_front",
    description: "Raise one specific window (pid + window_id) to the front. For a whole app use focus_app.",
    inputSchema: { type: "object", properties: WIN, required: ["pid"], additionalProperties: false },
    annotations: { title: "Focus window", readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "close_window",
    target: "invoke_menu",
    description: "Close one window through the app's File > Close Window menu (asks about unsaved work like a normal close).",
    inputSchema: { type: "object", properties: WIN, required: ["pid", "window_id"], additionalProperties: false },
    map: (args) => ({ ...args, path: ["File", "Close Window"] }),
    annotations: { title: "Close window", readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "move_resize_window",
    target: "set_window_frame",
    description: "Move and resize a window. x, y, width, height are in screen points.",
    inputSchema: {
      type: "object",
      properties: { ...WIN, x: { type: "number" }, y: { type: "number" }, width: { type: "number", exclusiveMinimum: 0 }, height: { type: "number", exclusiveMinimum: 0 } },
      required: ["pid", "window_id", "x", "y", "width", "height"],
      additionalProperties: false,
    },
    annotations: { title: "Move / resize window", readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
];

/** Short, plain first lines for Cua Driver's own tools, so a model picks the right one on turn 1.
 * They are added in front of the driver's description (kept in full) except where noted. */
export const DRIVER_HINTS: Record<string, { prefix?: string; replace?: string }> = {
  launch_app: {
    replace:
      "Launch an app in the BACKGROUND only; it does NOT come to the front. To open and show an app use open_app. Takes name or bundle_id (plus optional urls, additional_arguments, creates_new_application_instance, webkit_inspector_port). Returns pid and windows.",
  },
  bring_to_front: { prefix: "Prefer focus_app (whole app) or focus_window. " },
  list_apps: { prefix: "Prefer list_running_apps for a short list. " },
  get_window_state: { prefix: "Read a window: screenshot + numbered UI elements. Call it with pid + window_id from open_app, then click by element_index. " },
  click: { prefix: "Click by element_index (best) or window x,y. Needs pid + window_id. " },
  type_text: { prefix: "Type into the focused field of pid's window. " },
  hotkey: { prefix: "Press a shortcut, e.g. keys [\"cmd\",\"t\"]. " },
  clipboard_read: { prefix: "Read the clipboard text. " },
  clipboard_write: { prefix: "Put text on the clipboard. " },
};

// ---------------------------------------------------------------- tools/list

/** The tool list the models see: ours first, the driver's after, hints applied. */
export function augmentToolList(result: Json): Json {
  const tools = Array.isArray(result.tools) ? (result.tools as Json[]) : null;
  if (!tools) return result;
  const have = new Set(tools.map((tool) => String(tool.name)));
  const driver = tools.map((tool) => {
    const hint = DRIVER_HINTS[String(tool.name)];
    if (!hint) return tool;
    const description = typeof tool.description === "string" ? tool.description : "";
    return { ...tool, description: hint.replace ?? (hint.prefix ?? "") + description };
  });
  const added: ToolDef[] = VIRTUAL_TOOLS.filter((tool) => !have.has(tool.name));
  for (const alias of ALIASES) {
    if (have.has(alias.name) || !have.has(alias.target)) continue;
    added.push({ name: alias.name, description: alias.description, inputSchema: alias.inputSchema, annotations: alias.annotations });
  }
  return { ...result, tools: [...added, ...driver] };
}

export const LOCAL_TOOL_NAMES: ReadonlySet<string> = new Set(VIRTUAL_TOOLS.map((tool) => tool.name));
export const aliasFor = (name: string): Alias | undefined => ALIASES.find((alias) => alias.name === name);

// ---------------------------------------------------------------- validation

const CONTROL = /(?=\p{ASCII})\p{Cc}/u;
export function cleanName(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || CONTROL.test(value)) throw new Error(what + " must be plain text");
  const text = value.trim();
  if (!text || text.length > 150) throw new Error(what + " must be 1-150 characters");
  // A leading dash would be read by open(1) as an option.
  if (text.startsWith("-")) throw new Error(what + " must not start with a dash");
  return text;
}
function posInt(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(what + " must be a positive integer");
  return value;
}
function clampMs(value: unknown, def: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : def;
  return Math.min(Math.max(Math.round(n), 200), max);
}

const URL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
export function cleanUrl(value: unknown): string {
  if (typeof value !== "string" || CONTROL.test(value) || value.length > 2000) throw new Error("url must be plain text under 2000 characters");
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("url is not a valid address");
  }
  if (!URL_SCHEMES.has(parsed.protocol)) throw new Error("only http, https and mailto links can be opened");
  if (parsed.protocol !== "mailto:" && !parsed.hostname) throw new Error("url needs a host");
  return parsed.href;
}

// ---------------------------------------------------------------- macOS state

export interface MacApp { name: string; bundle_id: string | null; pid: number; frontmost: boolean; hidden: boolean; policy: "regular" | "accessory" | "prohibited" }
export interface MacWindow { window_id: number; pid: number; title: string; layer: number; bounds: { x: number; y: number; width: number; height: number } }
export interface MacState { apps: MacApp[]; windows: MacWindow[]; frontmost: MacApp | null }

// Reads running apps (NSWorkspace) and on-screen windows (CGWindowList, the ids
// Cua Driver uses). Neither needs a permission prompt.
const STATE_JXA = String.raw`
ObjC.import('AppKit'); ObjC.import('CoreGraphics');
function run() {
  var ws = $.NSWorkspace.sharedWorkspace;
  var front = ws.frontmostApplication;
  var frontPid = front ? Number(front.processIdentifier) : -1;
  var apps = [];
  var list = ObjC.unwrap(ws.runningApplications);
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    var p = Number(a.activationPolicy);
    var bid = a.bundleIdentifier; var nm = a.localizedName;
    apps.push({ name: nm ? ObjC.unwrap(nm) : '', bundle_id: bid ? ObjC.unwrap(bid) : null, pid: Number(a.processIdentifier),
      frontmost: Number(a.processIdentifier) === frontPid, hidden: Boolean(a.hidden), policy: p === 0 ? 'regular' : (p === 1 ? 'accessory' : 'prohibited') });
  }
  var raw = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID))) || [];
  var windows = [];
  for (var j = 0; j < raw.length; j++) {
    var w = raw[j]; var b = w.kCGWindowBounds || {};
    if ((w.kCGWindowLayer || 0) !== 0) continue;
    if ((b.Width || 0) < 40 || (b.Height || 0) < 40) continue;
    windows.push({ window_id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, title: w.kCGWindowName || '', layer: 0,
      bounds: { x: b.X || 0, y: b.Y || 0, width: b.Width || 0, height: b.Height || 0 } });
  }
  return JSON.stringify({ apps: apps, windows: windows });
}
`;

const ACTIVATE_JXA = String.raw`
ObjC.import('AppKit');
function run(argv) {
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(parseInt(argv[0], 10));
  if (!app) return 'gone';
  if (app.hidden) app.unhide;
  return String(app.activateWithOptions(3));
}
`;

export async function readMacState(run: Run): Promise<MacState> {
  const out = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", STATE_JXA], { timeoutMs: 6_000 });
  if (out.code !== 0) throw new Error("could not read the Mac's apps and windows: " + out.stderr.trim().slice(0, 200));
  const parsed = JSON.parse(out.stdout.trim()) as { apps: MacApp[]; windows: MacWindow[] };
  const apps = parsed.apps.filter((app) => app.pid > 0);
  return { apps, windows: parsed.windows, frontmost: apps.find((app) => app.frontmost) ?? null };
}

export interface Target { app?: string; bundle_id?: string; pid?: number }

const norm = (value: string) => value.toLowerCase().replace(/\.app$/, "").replace(/\s+/g, " ").trim();
export function findApp(state: MacState, target: Target): MacApp | null {
  const regular = state.apps.filter((app) => app.policy !== "prohibited");
  if (target.pid) return regular.find((app) => app.pid === target.pid) ?? null;
  if (target.bundle_id) return regular.find((app) => app.bundle_id?.toLowerCase() === target.bundle_id!.toLowerCase()) ?? null;
  if (target.app) {
    const want = norm(target.app);
    const exact = regular.filter((app) => norm(app.name) === want);
    const pool = exact.length ? exact : regular.filter((app) => norm(app.name).startsWith(want));
    return pool.find((app) => app.policy === "regular") ?? pool[0] ?? null;
  }
  return null;
}
/** Front-most window of the app: CGWindowList is ordered front to back. */
export const windowOf = (state: MacState, app: MacApp | null): MacWindow | null => (app ? state.windows.find((w) => w.pid === app.pid) ?? null : null);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const POLL_MS = 80;

export interface Deps { run: Run; now: () => number; sleep: (ms: number) => Promise<void> }
export const defaultDeps = (): Deps => ({ run: defaultRun, now: Date.now, sleep });

function ok(payload: Json, summary: string): ToolResult {
  return { content: [{ type: "text", text: summary + "\n" + JSON.stringify(payload) }], structuredContent: payload };
}
function fail(message: string, payload: Json = {}): ToolResult {
  return { content: [{ type: "text", text: message }], structuredContent: { ok: false, error: message, ...payload }, isError: true };
}
const brief = (app: MacApp | null, window: MacWindow | null) => ({
  app: app ? { name: app.name, bundle_id: app.bundle_id, pid: app.pid, frontmost: app.frontmost, hidden: app.hidden } : null,
  window: window ? { window_id: window.window_id, pid: window.pid, title: window.title, bounds: window.bounds } : null,
});

function targetOf(args: Json, allowPid: boolean): Target {
  const target: Target = { app: cleanName(args.app, "app"), bundle_id: cleanName(args.bundle_id, "bundle_id") };
  if (allowPid) target.pid = posInt(args.pid, "pid");
  if (!target.app && !target.bundle_id && !target.pid) throw new Error(allowPid ? "give app, bundle_id or pid" : "give app or bundle_id");
  return target;
}

/** Launch (or re-open), raise, and wait for a window. The core of open_app and focus_app. */
export async function openAndFocus(deps: Deps, target: Target, opts: { bringToFront: boolean; waitForWindow: boolean; timeoutMs: number; launch: boolean }): Promise<ToolResult> {
  const started = deps.now();
  let state = await readMacState(deps.run);
  let app = findApp(state, target);
  const wasRunning = Boolean(app);
  if (!app && !opts.launch) return fail("That app is not running.", { target });
  if (opts.launch || (app && opts.bringToFront && !app.frontmost)) {
    // open(1) is Launch Services: it starts the app or re-activates it, unhides it, and raises its window.
    const bundle = target.bundle_id ?? app?.bundle_id ?? undefined;
    const argv = [...(opts.bringToFront ? [] : ["-g"]), ...(bundle ? ["-b", bundle] : ["-a", target.app ?? app!.name])];
    const opened = await deps.run("/usr/bin/open", argv, { timeoutMs: 10_000 });
    if (opened.code !== 0 && !app) return fail("Could not open that app: " + (opened.stderr.trim().slice(0, 160) || "not found"), { target });
  }
  let activated = false;
  let window: MacWindow | null = null;
  for (;;) {
    state = await readMacState(deps.run);
    app = findApp(state, target);
    window = windowOf(state, app);
    const frontOk = !opts.bringToFront || Boolean(app?.frontmost);
    const windowOk = !opts.waitForWindow || Boolean(window);
    if (app && frontOk && windowOk) break;
    const elapsed = deps.now() - started;
    if (app && opts.bringToFront && !app.frontmost && !activated && elapsed > 700) {
      // Launch Services did not win the foreground: ask the app directly.
      activated = true;
      await deps.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", ACTIVATE_JXA, String(app.pid)], { timeoutMs: 4_000 });
    }
    if (elapsed >= opts.timeoutMs) break;
    await deps.sleep(POLL_MS);
  }
  const ms = deps.now() - started;
  if (!app) return fail("The app did not start in time.", { target, elapsed_ms: ms });
  const frontmost = Boolean(app.frontmost);
  const payload: Json = { ok: true, launched: !wasRunning, frontmost, window_ready: Boolean(window), elapsed_ms: ms, ...brief(app, window) };
  if (opts.bringToFront && !frontmost) payload.note = "App is running but macOS kept another app in front; try focus_app once more.";
  else if (opts.waitForWindow && !window) payload.note = "App is running but has no visible window yet (it may live in the menu bar).";
  return ok(payload, (wasRunning ? "Focused " : "Opened ") + app.name + (frontmost ? " (in front)" : "") + ".");
}

async function waitForWindow(deps: Deps, args: Json): Promise<ToolResult> {
  const target = targetOf(args, true);
  const needle = typeof args.title_contains === "string" ? args.title_contains.toLowerCase() : "";
  const needFront = args.require_frontmost === true;
  const timeoutMs = clampMs(args.timeout_ms, 8_000, 30_000);
  const started = deps.now();
  for (;;) {
    const state = await readMacState(deps.run);
    const app = findApp(state, target);
    const matches = app ? state.windows.filter((w) => w.pid === app.pid && (!needle || w.title.toLowerCase().includes(needle))) : [];
    if (app && matches.length && (!needFront || app.frontmost)) {
      return ok({ ok: true, elapsed_ms: deps.now() - started, ...brief(app, matches[0]) }, "Window ready: " + (matches[0].title || app.name));
    }
    if (deps.now() - started >= timeoutMs) {
      return fail("Timed out waiting for the window.", { elapsed_ms: deps.now() - started, running: Boolean(app) });
    }
    await deps.sleep(POLL_MS * 2);
  }
}

const trunc = (value: unknown, max: number) => (typeof value === "string" ? value.replace(CONTROL, " ").slice(0, max) : "");

export async function callLocalTool(name: string, rawArgs: unknown, deps: Deps = defaultDeps()): Promise<ToolResult> {
  const args: Json = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Json) : {};
  try {
    switch (name) {
      case "open_app":
        return await openAndFocus(deps, targetOf({ ...args, pid: undefined }, false), {
          bringToFront: args.bring_to_front !== false,
          waitForWindow: args.wait_for_window !== false,
          timeoutMs: clampMs(args.timeout_ms, 5_000, 20_000),
          launch: true,
        });
      case "focus_app": {
        const target = targetOf(args, true);
        return await openAndFocus(deps, target, {
          bringToFront: true,
          waitForWindow: args.wait_for_window !== false,
          timeoutMs: clampMs(args.timeout_ms, 4_000, 20_000),
          // A pid cannot be launched; a name or bundle id can.
          launch: !target.pid,
        });
      }
      case "wait_for_window":
        return await waitForWindow(deps, args);
      case "list_running_apps": {
        const state = await readMacState(deps.run);
        const all = args.include_background === true;
        const apps = state.apps.filter((app) => (all ? app.policy !== "prohibited" : app.policy === "regular")).map((app) => ({ name: app.name, bundle_id: app.bundle_id, pid: app.pid, frontmost: app.frontmost, hidden: app.hidden }));
        return ok({ ok: true, count: apps.length, apps }, apps.length + " apps running.");
      }
      case "get_frontmost_app": {
        const state = await readMacState(deps.run);
        const payload = { ok: true, ...brief(state.frontmost, windowOf(state, state.frontmost)) };
        return ok(payload, state.frontmost ? "Front app: " + state.frontmost.name : "No front app.");
      }
      case "open_url": {
        const url = cleanUrl(args.url);
        const browser = cleanName(args.app, "app");
        const opened = await deps.run("/usr/bin/open", browser ? ["-a", browser, url] : [url], { timeoutMs: 10_000 });
        if (opened.code !== 0) return fail("Could not open the link: " + opened.stderr.trim().slice(0, 160));
        await deps.sleep(300);
        const state = await readMacState(deps.run).catch(() => null);
        return ok({ ok: true, url, opened_in: state?.frontmost?.name ?? browser ?? "default app" }, "Opened " + url);
      }
      case "show_notification": {
        const title = trunc(args.title, 100), message = trunc(args.message, 300), subtitle = trunc(args.subtitle, 100);
        if (!title || !message) return fail("title and message are required");
        const script = [
          "on run argv",
          "if (item 3 of argv) is \"yes\" then",
          "display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 4 of argv) sound name \"default\"",
          "else",
          "display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 4 of argv)",
          "end if",
          "end run",
        ];
        const out = await deps.run("/usr/bin/osascript", [...script.flatMap((line) => ["-e", line]), title, message, args.sound === true ? "yes" : "no", subtitle], { timeoutMs: 5_000 });
        return out.code === 0 ? ok({ ok: true }, "Notification shown.") : fail("Could not show the notification: " + out.stderr.trim().slice(0, 160));
      }
      default:
        return fail("Unknown tool " + name);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

// ---------------------------------------------------------------- bridge helpers

/** tools/list answer line -> same line with our tools added; anything else is returned untouched. */
export function augmentToolsListLine(line: string): string {
  try {
    const frame = JSON.parse(line);
    if (frame && !frame.method && frame.result && Array.isArray(frame.result.tools)) {
      return JSON.stringify({ ...frame, result: augmentToolList(frame.result) });
    }
  } catch {
    // not a frame
  }
  return line;
}

export type LocalFrame = { kind: "pass"; line: string } | { kind: "local"; id: unknown; name: string; args: unknown };

/** A tools/call for one of our tools is answered here; an alias is rewritten to its driver tool; the rest passes. */
export function routeLocalFrame(line: string): LocalFrame {
  try {
    const frame = JSON.parse(line);
    if (frame && frame.method === "tools/call" && frame.params && typeof frame.params.name === "string") {
      const name: string = frame.params.name;
      if (LOCAL_TOOL_NAMES.has(name)) return { kind: "local", id: frame.id ?? null, name, args: frame.params.arguments };
      const alias = aliasFor(name);
      if (alias) {
        const args = frame.params.arguments && typeof frame.params.arguments === "object" ? (frame.params.arguments as Json) : {};
        return { kind: "pass", line: JSON.stringify({ ...frame, params: { ...frame.params, name: alias.target, arguments: alias.map ? alias.map(args) : args } }) };
      }
    }
  } catch {
    // not a frame
  }
  return { kind: "pass", line };
}
