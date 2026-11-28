// A terminal session runs a real shell with a terminal attached (macOS and
// Linux, through `script`): what is typed comes back as output, output
// printed before anyone attached is replayed, and the session leaves the
// registry on exit.
import { describe, expect, it } from "vitest";

import { clampSize, ptyWrap, sizedShell, TerminalRegistry, type TerminalEvent } from "./terminal.ts";

const unix = process.platform === "darwin" || process.platform === "linux";

function collect(session: { subscribe(listener: (event: TerminalEvent) => void): () => void }) {
  let text = "";
  let exit: TerminalEvent | null = null;
  session.subscribe((event) => {
    if (event.type === "output") text += event.data;
    else exit = event;
  });
  return { text: () => text, exit: () => exit };
}

async function until(check: () => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe("terminal sessions", () => {
  it.skipIf(!unix)("gives the shell a real tty, echoes input and replays to late subscribers", async () => {
    const registry = new TerminalRegistry();
    const session = registry.open({ command: "sh", args: sizedShell(40, 12, "sh").slice(1), cols: 40, rows: 12, label: "test" }, "desktop");
    const early = collect(session);
    session.write("tty >/dev/null && echo tty-yes-$((20+22)); stty size\n");
    await until(() => early.text().includes("tty-yes-42") && early.text().includes("12 40"));
    const late = collect(session);
    expect(late.text()).toContain("tty-yes-42");
    session.write("exit 3\n");
    await until(() => late.exit() !== null);
    expect(late.exit()).toMatchObject({ type: "exit" });
    expect(registry.get(session.id)).toBeUndefined();
  });

  it.skipIf(!unix)("closes a shell nobody has watched for the detached window", async () => {
    const registry = new TerminalRegistry(process.platform, 150);
    const session = registry.open({ command: "sh", args: ["-c", "cat"], cols: 40, rows: 12, label: "test" }, "companion:phone");
    // Watching holds it open past the window.
    const unsubscribe = session.subscribe(() => {});
    await new Promise((done) => setTimeout(done, 300));
    expect(registry.get(session.id)).toBe(session);
    // Put away: it closes on its own.
    unsubscribe();
    await until(() => registry.get(session.id) === undefined);
  });

  it("wraps commands per platform and clamps sizes", () => {
    expect(ptyWrap({ command: "bash", args: ["-l"] }, "darwin")).toEqual({ command: "bash", args: ["-c", 'exec script -q /dev/null "$@" < <(cat)', "atomic-terminal", "bash", "-l"] });
    expect(ptyWrap({ command: "sh", args: ["-c", "echo it's"] }, "linux")).toEqual({ command: "script", args: ["-qfc", `'sh' '-c' 'echo it'\\''s'`, "/dev/null"] });
    expect(ptyWrap({ command: "powershell.exe", args: [] }, "win32")).toEqual({ command: "powershell.exe", args: [] });
    expect(clampSize(5000, 30)).toBe(500);
    expect(clampSize("x", 30)).toBe(30);
  });
});
