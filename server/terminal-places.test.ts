import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { terminalSpec, type TerminalDeps } from "./terminal-places.ts";
import type { AppConfig } from "./config.ts";

const deps = (features: AppConfig["features"]): TerminalDeps => ({
  cfg: () => ({ features }) as AppConfig,
  dataDir: "/tmp/atomic-test",
  hasBot: (id) => id === "b1",
  localVmContainer: () => "atomic-vm-b1",
});
const size = { cols: 80, rows: 24 };
const status = (p: Promise<unknown>) => p.then(() => 0, (e: { status: number }) => e.status);

describe("terminalSpec", () => {
  it("is on unless turned off, and refuses local until its own switch is on", async () => {
    expect(await status(terminalSpec(deps({ terminal: false }), "b1", "vm", undefined, size))).toBe(403);
    expect(await status(terminalSpec(deps({}), "nope", "vm", undefined, size))).toBe(404);
    expect(await status(terminalSpec(deps({}), "b1", "local", undefined, size))).toBe(403);
    expect(await status(terminalSpec(deps({ localTerminal: true, terminal: false }), "b1", "local", undefined, size))).toBe(403);
    expect(await status(terminalSpec(deps({ terminal: true }), "nope", "vm", undefined, size))).toBe(404);
    expect(await status(terminalSpec(deps({ terminal: true }), "b1", "local", undefined, size))).toBe(403);
    expect(await status(terminalSpec(deps({ terminal: true }), "b1", "cloud", undefined, size))).toBe(409);
  });

  it("opens a login shell on this computer sized at open", async () => {
    const spec = await terminalSpec(deps({ terminal: true, localTerminal: true }), "b1", "local", undefined, { cols: 50, rows: 20 }, "darwin");
    expect(spec.command).toBe("sh");
    expect(spec.args[1]).toMatch(/^stty cols 50 rows 20 .*exec ".*" -l$/);
    expect(spec.label).toBe("This computer");
    // A bot that never ran still gets a folder to start in.
    expect(existsSync(spec.cwd!)).toBe(true);
    const win = await terminalSpec(deps({ terminal: true, localTerminal: true }), "b1", "local", undefined, size, "win32");
    expect(win.command).toBe("powershell.exe");
  });
});
