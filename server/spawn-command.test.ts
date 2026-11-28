// The Windows launch rules, driven from any OS through an injected host.
// server/env-path.test.ts runs the same rules against a real Windows disk.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import {
  cmdShellPlan,
  planOptions,
  planSpawn,
  quoteCmdArgument,
  UnsafeShellArgumentError,
  type SpawnHost,
} from "./spawn-command.ts";

const ELECTRON = "C:\\Program Files\\Atomic\\Atomic.exe";
const PREFIX = "C:\\Users\\Pat Doe\\.atomic-app\\tools\\npm";
const CLEAR = "C:\\Users\\Pat Doe\\.atomic-app\\tools\\node\\bin\\clear-run-as-node.cjs";

/** A Windows machine made of a file table. Directories are implied. */
function windowsHost(files: Record<string, string>, overrides: Partial<SpawnHost> = {}): SpawnHost {
  const lower = new Map(Object.entries(files).map(([path, body]) => [path.toLowerCase(), body]));
  return {
    platform: "win32",
    env: { PATHEXT: ".com;.exe;.bat;.cmd", ComSpec: "C:\\Windows\\system32\\cmd.exe" },
    path: [PREFIX, "C:\\Windows\\system32"].join(";"),
    isFile: (path) => lower.has(path.toLowerCase()),
    readText: (path) => lower.get(path.toLowerCase()) ?? null,
    listDir: (dir) => {
      const prefix = `${dir.toLowerCase()}\\`;
      const names = new Set<string>();
      for (const path of Object.keys(files)) {
        if (path.toLowerCase().startsWith(prefix)) names.add(path.slice(prefix.length).split("\\")[0]!);
      }
      return [...names];
    },
    execPath: ELECTRON,
    electron: true,
    electronNodeRequire: null,
    ...overrides,
  };
}

// The exact bytes npm 10/11 writes for a node-script bin (codex, claude).
const jsShim = (target: string) => `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*
`.replaceAll("\n", "\r\n");

const CODEX_JS = `${PREFIX}\\node_modules\\@openai\\codex\\bin\\codex.js`;

describe("planSpawn off Windows", () => {
  it.each(["darwin", "linux"] as const)("is the identity on %s: the kernel resolves PATH and #!", (platform) => {
    const host = windowsHost({ [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js") }, { platform });
    expect(planSpawn("codex", ["login", "--device-auth"], host)).toEqual({ command: "codex", args: ["login", "--device-auth"] });
  });
});

describe("planSpawn on Windows", () => {
  it("runs codex.cmd's script on Atomic itself as Node when the PC has no node.exe (the 0.1.124 spawn EINVAL)", () => {
    const host = windowsHost({
      [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js"),
      [CODEX_JS]: "#!/usr/bin/env node\n",
    });
    const plan = planSpawn("codex", ["login", "--device-auth"], host);
    expect(plan).toEqual({
      command: ELECTRON,
      args: [CODEX_JS, "login", "--device-auth"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    expect(plan.command.toLowerCase()).not.toMatch(/\.cmd$/);
  });

  it("loads the clear-env script so ELECTRON_RUN_AS_NODE does not leak into what the engine starts", () => {
    const host = windowsHost(
      {
        [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js"),
        [CODEX_JS]: "",
        [CLEAR]: "delete process.env.ELECTRON_RUN_AS_NODE;\n",
      },
      { electronNodeRequire: CLEAR },
    );
    expect(planSpawn("codex", ["--version"], host).args).toEqual(["--require", CLEAR, CODEX_JS, "--version"]);
  });

  it("prefers a real node.exe on PATH, and never Atomic's own node.cmd shim", () => {
    const host = windowsHost(
      {
        [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js"),
        [CODEX_JS]: "",
        "C:\\Users\\Pat Doe\\.atomic-app\\tools\\node\\bin\\node.cmd": "@echo off\r\n",
        "C:\\Program Files\\nodejs\\node.exe": "MZ",
      },
      { path: [PREFIX, "C:\\Users\\Pat Doe\\.atomic-app\\tools\\node\\bin", "C:\\Program Files\\nodejs"].join(";") },
    );
    expect(planSpawn("codex", ["--version"], host)).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [CODEX_JS, "--version"],
    });
  });

  it("uses this process as node when it is plain Node (a server install), with no extra env", () => {
    const host = windowsHost(
      { [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js"), [CODEX_JS]: "" },
      { electron: false, execPath: "C:\\node\\node.exe" },
    );
    expect(planSpawn("codex", [], host)).toEqual({ command: "C:\\node\\node.exe", args: [CODEX_JS] });
  });

  it("runs an extensionless #!node bin through node (opencode-ai's bin/opencode)", () => {
    const target = `${PREFIX}\\node_modules\\opencode-ai\\bin\\opencode`;
    const host = windowsHost({
      [`${PREFIX}\\opencode.cmd`]: jsShim("node_modules\\opencode-ai\\bin\\opencode"),
      [target]: "#!/usr/bin/env node\nrequire('child_process')\n",
    });
    expect(planSpawn("opencode", ["--version"], host)).toEqual({
      command: ELECTRON,
      args: [target, "--version"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
  });

  it("runs the native .exe a shim wraps directly", () => {
    const exe = `${PREFIX}\\node_modules\\pkg\\bin\\tool.exe`;
    const host = windowsHost({ [`${PREFIX}\\tool.cmd`]: `@ECHO off\r\n"%dp0%\\node_modules\\pkg\\bin\\tool.exe"   %*\r\n`, [exe]: "MZ" });
    expect(planSpawn("tool", ["-v"], host)).toEqual({ command: exe, args: ["-v"] });
  });

  it("runs a real .exe directly, path with spaces and all", () => {
    const exe = "C:\\Program Files\\Tailscale\\tailscale.exe";
    const host = windowsHost({ [exe]: "MZ" });
    expect(planSpawn(exe, ["status", "--json"], host)).toEqual({ command: exe, args: ["status", "--json"] });
    const onPath = windowsHost({ "C:\\Program Files\\Git\\cmd\\git.exe": "MZ" }, { path: "C:\\Program Files\\Git\\cmd" });
    expect(planSpawn("git", ["--version"], onPath)).toEqual({ command: "C:\\Program Files\\Git\\cmd\\git.exe", args: ["--version"] });
  });

  it("prefers the PATHEXT hit over the extensionless POSIX shim npm writes beside it", () => {
    const host = windowsHost({
      [`${PREFIX}\\codex`]: "#!/bin/sh\nexec node ...\n",
      [`${PREFIX}\\codex.cmd`]: jsShim("node_modules\\@openai\\codex\\bin\\codex.js"),
      [CODEX_JS]: "",
    });
    expect(planSpawn("codex", [], host).args).toEqual([CODEX_JS]);
  });

  it("falls back to the package.json bin when a shim's text is not npm's", () => {
    const pkg = `${PREFIX}\\node_modules\\@acme\\tool`;
    const host = windowsHost({
      [`${PREFIX}\\acme.cmd`]: "@echo off\r\ncall some-launcher %*\r\n",
      [`${pkg}\\package.json`]: JSON.stringify({ name: "@acme/tool", bin: { acme: "dist/cli.mjs" } }),
      [`${pkg}\\dist\\cli.mjs`]: "",
    });
    expect(planSpawn("acme", ["run"], host)).toEqual({
      command: ELECTRON,
      args: [`${pkg}\\dist\\cli.mjs`, "run"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
  });

  it("runs a shim it cannot read through cmd.exe, fully escaped, instead of failing with EINVAL", () => {
    const shim = "C:\\Program Files (x86)\\Vendor\\vendor.cmd";
    const host = windowsHost({ [shim]: "@echo off\r\ncustom-launcher %*\r\n" }, { path: "C:\\Program Files (x86)\\Vendor" });
    const plan = planSpawn("vendor", ["a b", "x&y|z"], host);
    expect(plan.command).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    // the path stays one word; every metacharacter is escaped
    expect(plan.args[3]).toBe(
      '"C:\\Program^ Files^ ^(x86^)\\Vendor\\vendor.cmd ^^^"a^^^ b^^^" ^^^"x^^^&y^^^|z^^^""',
    );
  });

  it("runs a bare #!node script through node: Windows has no #!", () => {
    const script = "C:\\repo\\server\\testing\\fake-cli.ts";
    const host = windowsHost({ [script]: "#!/usr/bin/env node\nconsole.log(1)\n" }, { electron: false, execPath: "C:\\node\\node.exe" });
    expect(planSpawn(script, ["a"], host)).toEqual({ command: "C:\\node\\node.exe", args: [script, "a"] });
  });

  it("hands an unknown name back unchanged so spawn reports its own ENOENT (\"not installed\")", () => {
    expect(planSpawn("ollama", ["--version"], windowsHost({}))).toEqual({ command: "ollama", args: ["--version"] });
  });
});

describe("quoteCmdArgument", () => {
  it("quotes spaces and escapes every cmd metacharacter", () => {
    expect(quoteCmdArgument("C:\\Program Files\\x", false)).toBe('^"C:\\Program^ Files\\x^"');
    expect(quoteCmdArgument("%PATH%", false)).toBe('^"^%PATH^%^"');
    expect(quoteCmdArgument("a&b|c<d>e^f", false)).toBe('^"a^&b^|c^<d^>e^^f^"');
  });

  it("escapes embedded quotes and the backslashes before them for the program's argv parser", () => {
    expect(quoteCmdArgument('say "hi"', false)).toBe('^"say^ \\^"hi\\^"^"');
    expect(quoteCmdArgument("dir\\", false)).toBe('^"dir\\\\^"');
  });

  it("escapes twice for a .cmd/.bat target, which re-parses %*", () => {
    expect(quoteCmdArgument("&", true)).toBe('^^^"^^^&^^^"');
  });

  it.each(["a\nb", "a\r\nb", "a\0b"])("refuses %j: cmd.exe cannot carry it", (arg) => {
    expect(() => quoteCmdArgument(arg, true)).toThrow(UnsafeShellArgumentError);
  });

  it("refuses an unsafe argument for the whole launch, not just the one word", () => {
    const host = windowsHost({ "C:\\v\\v.cmd": "@echo off\r\n" }, { path: "C:\\v" });
    expect(() => planSpawn("v", ["ok", "line\nbreak"], host)).toThrow(/line break/);
  });
});

describe("planOptions", () => {
  it("adds the plan's env on top of the caller's and always hides the console", () => {
    const opts = planOptions({ command: ELECTRON, args: [], env: { ELECTRON_RUN_AS_NODE: "1" } }, { PATH: "x", A: "1" });
    expect(opts).toEqual({ env: { PATH: "x", A: "1", ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true });
    expect(planOptions({ command: "git", args: [] })).toEqual({ windowsHide: true });
  });

  it("marks cmd.exe launches verbatim", () => {
    const plan = cmdShellPlan("C:\\v\\v.cmd", ["x"], windowsHost({}));
    expect(planOptions(plan)).toEqual({ windowsHide: true, windowsVerbatimArguments: true });
  });
});

// The escaping is only worth anything if cmd.exe agrees: on Windows, run a
// .cmd that is not npm's (so it goes through cmd.exe) and compare argv.
describe.skipIf(process.platform !== "win32")("cmd.exe round trip (Windows)", () => {
  it("delivers hostile arguments to the program byte for byte", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { systemSpawnHost } = await import("./spawn-command.ts");
    const dir = mkdtempSync(join(tmpdir(), "omb spawn ("));
    try {
      const echo = join(dir, "echo-argv.js");
      writeFileSync(echo, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
      const shim = join(dir, "hostile.cmd");
      writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${echo}" %*\r\n`);
      const payload = JSON.stringify({ mcpServers: { x: { command: "C:\\Program Files\\nodejs\\node.exe", args: ["a b", "%PATH%", "x&y|z", "q^r", "<in>out", "!bang!"], env: { T: 'he said "hi"' } } } });
      const args = ["--mcp-config", payload, "spaced arg", "trailing\\", ""];
      const plan = planSpawn(shim, args, systemSpawnHost());
      expect(plan.windowsVerbatimArguments).toBe(true);
      const out = execFileSync(plan.command, plan.args, { ...planOptions(plan), encoding: "utf8" });
      expect(JSON.parse(out)).toEqual(args);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
