import { describe, expect, it } from "vitest";
import {
  ALIASES,
  VIRTUAL_TOOLS,
  augmentToolList,
  augmentToolsListLine,
  callLocalTool,
  cleanName,
  cleanUrl,
  findApp,
  routeLocalFrame,
  type Deps,
  type MacState,
} from "./local-computer-tools.ts";
import { computerToolRefusal } from "./atomic-live/tool-policy.ts";

const calc = { name: "Calculator", bundle_id: "com.apple.calculator", pid: 50, frontmost: false, hidden: false, policy: "regular" as const };
const finder = { name: "Finder", bundle_id: "com.apple.finder", pid: 10, frontmost: true, hidden: false, policy: "regular" as const };
const win = { window_id: 9, pid: 50, title: "Calculator", layer: 0, bounds: { x: 1, y: 2, width: 230, height: 408 } };

/** A fake Mac: open(1) starts Calculator after a delay and, optionally, refuses to give it the foreground. */
function fakeMac(options: { stealsFocus?: boolean; startsAfterPolls?: number } = {}) {
  const log: string[][] = [];
  let polls = 0;
  let launched = false;
  let focused = false;
  let clock = 0;
  const state = (): MacState => {
    polls++;
    const running = launched && polls > (options.startsAfterPolls ?? 0);
    const apps = [{ ...finder, frontmost: !(running && focused) }, ...(running ? [{ ...calc, frontmost: focused }] : [])];
    return { apps, windows: running ? [win] : [], frontmost: apps.find((a) => a.frontmost) ?? null };
  };
  const deps: Deps = {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    run: async (command, args) => {
      log.push([command, ...args]);
      if (command === "/usr/bin/open") { launched = true; focused = !options.stealsFocus; return { code: 0, stdout: "", stderr: "" }; }
      if (command === "/usr/bin/osascript" && args.includes("-l") && args.some((a) => a.includes("activateWithOptions"))) { focused = true; return { code: 0, stdout: "true", stderr: "" }; }
      if (command === "/usr/bin/osascript") { const s = state(); return { code: 0, stdout: JSON.stringify({ apps: s.apps, windows: s.windows }), stderr: "" }; }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  };
  return { deps, log };
}

describe("tool catalog", () => {
  it("has a strict, plain object schema for every new tool", () => {
    const names = [...VIRTUAL_TOOLS.map((t) => t.name), ...ALIASES.map((a) => a.name)];
    expect(names).toEqual(expect.arrayContaining(["open_app", "focus_app", "focus_window", "wait_for_window", "list_running_apps", "get_frontmost_app", "open_url", "show_notification", "close_window", "move_resize_window"]));
    expect(new Set(names).size).toBe(names.length);
    for (const tool of [...VIRTUAL_TOOLS, ...ALIASES]) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.description.length).toBeLessThan(260); // short enough for a voice-routed model
    }
  });

  it("makes open_app bring to front by default", () => {
    const open = VIRTUAL_TOOLS.find((t) => t.name === "open_app")!;
    const props = open.inputSchema.properties as Record<string, { default?: unknown }>;
    expect(props.bring_to_front.default).toBe(true);
    expect(props.wait_for_window.default).toBe(true);
  });

  it("adds ours first, keeps every driver tool, and only aliases tools the driver has", () => {
    const driver = ["launch_app", "bring_to_front", "invoke_menu", "set_window_frame", "click", "list_apps"].map((name) => ({ name, description: "Driver " + name + ".", inputSchema: { type: "object" } }));
    const out = augmentToolList({ tools: driver }) as { tools: Array<{ name: string; description: string }> };
    const names = out.tools.map((t) => t.name);
    expect(names[0]).toBe("open_app");
    for (const t of driver) expect(names).toContain(t.name);
    expect(names).toEqual(expect.arrayContaining(["focus_window", "close_window", "move_resize_window"]));
    expect(out.tools.find((t) => t.name === "launch_app")!.description).toMatch(/BACKGROUND.*open_app/s);
    expect(out.tools.find((t) => t.name === "click")!.description).toMatch(/^Click by element_index.*Driver click\./s);
    const partial = augmentToolList({ tools: [{ name: "click", description: "x", inputSchema: {} }] }) as { tools: Array<{ name: string }> };
    expect(partial.tools.map((t) => t.name)).not.toContain("focus_window");
  });

  it("never shadows a driver tool with the same name", () => {
    const out = augmentToolList({ tools: [{ name: "open_url", description: "driver's", inputSchema: {} }] }) as { tools: Array<{ name: string; description: string }> };
    expect(out.tools.filter((t) => t.name === "open_url")).toEqual([{ name: "open_url", description: "driver's", inputSchema: {} }]);
  });

  it("rewrites only tools/list answers", () => {
    const answer = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(JSON.parse(augmentToolsListLine(answer)).result.tools.length).toBe(VIRTUAL_TOOLS.length);
    const other = JSON.stringify({ jsonrpc: "2.0", id: 3, result: { content: [] } });
    expect(augmentToolsListLine(other)).toBe(other);
    expect(augmentToolsListLine("not json")).toBe("not json");
  });
});

describe("routing", () => {
  const call = (name: string, args: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
  it("answers our tools locally and keeps the request id", () => {
    expect(routeLocalFrame(call("open_app", { app: "Calculator" }))).toEqual({ kind: "local", id: 7, name: "open_app", args: { app: "Calculator" } });
  });
  it("rewrites aliases to the driver tool", () => {
    const routed = routeLocalFrame(call("close_window", { pid: 5, window_id: 6 }));
    expect(routed.kind).toBe("pass");
    expect(JSON.parse((routed as { line: string }).line).params).toEqual({ name: "invoke_menu", arguments: { pid: 5, window_id: 6, path: ["File", "Close Window"] } });
    expect(JSON.parse((routeLocalFrame(call("focus_window", { pid: 5 })) as { line: string }).line).params.name).toBe("bring_to_front");
  });
  it("passes driver calls and non-calls through untouched", () => {
    const click = call("click", { pid: 1 });
    expect(routeLocalFrame(click)).toEqual({ kind: "pass", line: click });
    expect(routeLocalFrame("junk")).toEqual({ kind: "pass", line: "junk" });
  });
});

describe("open_app / focus_app foregrounding", () => {
  it("opens, raises and returns the window in one call", async () => {
    const mac = fakeMac();
    const result = await callLocalTool("open_app", { app: "calculator" }, mac.deps);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ ok: true, launched: true, frontmost: true, window_ready: true, app: { name: "Calculator", pid: 50 }, window: { window_id: 9, pid: 50 } });
    expect(mac.log.find((c) => c[0] === "/usr/bin/open")).toEqual(["/usr/bin/open", "-a", "calculator"]);
  });

  it("waits for a slow launch instead of making the model poll", async () => {
    const mac = fakeMac({ startsAfterPolls: 4 });
    const result = await callLocalTool("open_app", { app: "Calculator", timeout_ms: 5000 }, mac.deps);
    expect(result.structuredContent).toMatchObject({ ok: true, window_ready: true, frontmost: true });
  });

  it("asks the app to activate when Launch Services leaves another app in front", async () => {
    const mac = fakeMac({ stealsFocus: true });
    const result = await callLocalTool("open_app", { app: "Calculator" }, mac.deps);
    expect(result.structuredContent).toMatchObject({ ok: true, frontmost: true });
    expect(mac.log.some((c) => c.some((a) => a.includes("activateWithOptions")))).toBe(true);
  });

  it("quiet open (-g) does not raise", async () => {
    const mac = fakeMac({ stealsFocus: true });
    const result = await callLocalTool("open_app", { app: "Calculator", bring_to_front: false }, mac.deps);
    expect(mac.log.find((c) => c[0] === "/usr/bin/open")).toEqual(["/usr/bin/open", "-g", "-a", "Calculator"]);
    expect(result.structuredContent).toMatchObject({ ok: true, frontmost: false });
    expect(mac.log.some((c) => c.some((a) => a.includes("activateWithOptions")))).toBe(false);
  });

  it("prefers the bundle id and never passes a dash-led name to open", async () => {
    const mac = fakeMac();
    await callLocalTool("open_app", { bundle_id: "com.apple.calculator" }, mac.deps);
    expect(mac.log.find((c) => c[0] === "/usr/bin/open")).toEqual(["/usr/bin/open", "-b", "com.apple.calculator"]);
    const bad = await callLocalTool("open_app", { app: "-a evil" }, fakeMac().deps);
    expect(bad.isError).toBe(true);
    expect(cleanName("Calculator", "app")).toBe("Calculator");
    for (const code of [...Array.from({ length: 32 }, (_, i) => i), 127]) {
      expect(() => cleanName(`a${String.fromCharCode(code)}b`, "app")).toThrow();
    }
    expect(cleanName("Café", "app")).toBe("Café");
  });

  it("focus_app on a pid that is not running reports it and never launches", async () => {
    const mac = fakeMac();
    const result = await callLocalTool("focus_app", { pid: 999 }, mac.deps);
    expect(result.isError).toBe(true);
    expect(mac.log.some((c) => c[0] === "/usr/bin/open")).toBe(false);
  });

  it("requires a target", async () => {
    expect((await callLocalTool("open_app", {}, fakeMac().deps)).isError).toBe(true);
  });
});

describe("wait_for_window, list and frontmost", () => {
  it("returns the window once it appears, times out otherwise", async () => {
    const mac = fakeMac({ startsAfterPolls: 3 });
    await callLocalTool("open_app", { app: "Calculator", wait_for_window: false, bring_to_front: false, timeout_ms: 200 }, mac.deps);
    const ready = await callLocalTool("wait_for_window", { app: "Calculator", title_contains: "calc" }, fakeMac().deps);
    expect(ready.isError).toBe(true); // nothing launched in that fake Mac
    const launched = fakeMac();
    await callLocalTool("open_app", { app: "Calculator" }, launched.deps);
    expect((await callLocalTool("wait_for_window", { app: "Calculator", title_contains: "CALC" }, launched.deps)).structuredContent).toMatchObject({ ok: true, window: { window_id: 9 } });
    expect((await callLocalTool("wait_for_window", { app: "Calculator", title_contains: "zzz", timeout_ms: 300 }, launched.deps)).isError).toBe(true);
  });

  it("lists visible apps and the front app", async () => {
    const mac = fakeMac();
    const apps = await callLocalTool("list_running_apps", {}, mac.deps);
    expect((apps.structuredContent as { apps: Array<{ name: string }> }).apps.map((a) => a.name)).toEqual(["Finder"]);
    expect((await callLocalTool("get_frontmost_app", {}, mac.deps)).structuredContent).toMatchObject({ app: { name: "Finder" } });
  });

  it("matches names loosely but not by accident", () => {
    const state: MacState = { apps: [finder, calc], windows: [], frontmost: finder };
    expect(findApp(state, { app: "Calculator.app" })?.pid).toBe(50);
    expect(findApp(state, { app: "calc" })?.pid).toBe(50);
    expect(findApp(state, { app: "Notes" })).toBeNull();
    expect(findApp(state, { bundle_id: "COM.APPLE.FINDER" })?.pid).toBe(10);
  });
});

describe("open_url and notifications", () => {
  it("opens only web and mail links, in the default browser unless one is named", async () => {
    expect(cleanUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "ssh://x", "x-apple.systempreferences:", "nope", "https://"]) expect(() => cleanUrl(bad)).toThrow();
    const mac = fakeMac();
    const ok = await callLocalTool("open_url", { url: "https://example.com" }, mac.deps);
    expect(ok.structuredContent).toMatchObject({ ok: true, url: "https://example.com/" });
    expect(mac.log[0]).toEqual(["/usr/bin/open", "https://example.com/"]);
    const named = fakeMac();
    await callLocalTool("open_url", { url: "https://example.com", app: "Safari" }, named.deps);
    expect(named.log[0]).toEqual(["/usr/bin/open", "-a", "Safari", "https://example.com/"]);
    expect((await callLocalTool("open_url", { url: "file:///etc/passwd" }, fakeMac().deps)).isError).toBe(true);
  });

  it("passes notification text as separate arguments, never inside the script", async () => {
    const mac = fakeMac();
    mac.deps.run = async (command, args) => { mac.log.push([command, ...args]); return { code: 0, stdout: "", stderr: "" }; };
    const result = await callLocalTool("show_notification", { title: 'Done" & do shell script "x', message: "All set", sound: true }, mac.deps);
    expect(result.isError).toBeUndefined();
    const call = mac.log[0];
    expect(call.filter((a) => a === "-e").length).toBeGreaterThan(3);
    expect(call.join("\n")).not.toMatch(/\n[^\n]*do shell script[^\n]*\n(?=-e)/);
    expect(call.slice(-4)).toEqual(['Done" & do shell script "x', "All set", "yes", ""]);
  });
});

describe("safety rules still apply", () => {
  const frame = (name: string, args: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  it("checks clipboard_write text like typed text", () => {
    expect(computerToolRefusal(frame("clipboard_write", { text: "rm -rf ~" }))).toBeTruthy();
    expect(computerToolRefusal(frame("clipboard_write", { text: "hello" }))).toBeUndefined();
  });
  it("leaves the new tools to the gate, which runs before the bridge answers them", () => {
    expect(computerToolRefusal(frame("open_app", { app: "Calculator" }))).toBeUndefined();
  });
});
