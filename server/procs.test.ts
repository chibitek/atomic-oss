import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  assertSafeCliArgv,
  describeProbeFailure,
  describeSpawnFailure,
  probeCli,
  estimatedWindowsCommandLineChars,
  spawnFailureIsTransient,
  WINDOWS_SAFE_COMMAND_LINE_CHARS,
} from "./procs.ts";

const errno = (code: string) => Object.assign(new Error(`spawn claude ${code}`), { code }) as NodeJS.ErrnoException;

describe("failed CLI spawns", () => {
  it("launches again only when the cause can pass on its own", () => {
    // in use, mid-update or out of handles: always worth one more try
    for (const code of ["EBUSY", "ETXTBSY", "EAGAIN", "EMFILE", "ENFILE", "UNKNOWN"]) {
      expect(spawnFailureIsTransient(errno(code), false)).toBe(true);
    }
    // a file that was there a moment ago was being replaced, not removed
    for (const code of ["ENOENT", "EACCES", "EPERM"]) {
      expect(spawnFailureIsTransient(errno(code), true)).toBe(true);
      expect(spawnFailureIsTransient(errno(code), false)).toBe(false);
    }
    expect(spawnFailureIsTransient(errno("ENAMETOOLONG"), true)).toBe(false);
  });

  it("says what failed in words, not as an errno string", () => {
    expect(describeSpawnFailure(errno("EBUSY"), "claude").message).toMatch(/program file was in use/);
    expect(describeSpawnFailure(errno("UNKNOWN"), "claude").message).toMatch(/Windows refused to run it/);
    expect(describeSpawnFailure(errno("EMFILE"), "claude").message).toMatch(/out of process or file handles/);
    expect(describeSpawnFailure(errno("EXDEV"), "claude").message).toBe("`claude` could not start (EXDEV)");
    for (const code of ["EBUSY", "UNKNOWN", "EMFILE"]) expect(describeSpawnFailure(errno(code), "claude").setup).toBe(false);
  });
});

describe("Windows CLI argument safety", () => {
  it("accepts ordinary launches", () => {
    const resolved = { command: "agy.exe", args: ["--model", "gemini-3.1-pro-high"] };
    expect(estimatedWindowsCommandLineChars(resolved)).toBeLessThan(WINDOWS_SAFE_COMMAND_LINE_CHARS);
    expect(() => assertSafeCliArgv(resolved, "win32")).not.toThrow();
  });

  it("rejects a prompt-sized argv before CreateProcess can fail opaquely", () => {
    const resolved = { command: "agy.exe", args: ["--print", "x".repeat(40_000)] };
    expect(() => assertSafeCliArgv(resolved, "win32")).toThrow(
      /pass large prompts through stdin or a file/,
    );
    try {
      assertSafeCliArgv(resolved, "win32");
    } catch (error) {
      expect((error as NodeJS.ErrnoException).code).toBe("ENAMETOOLONG");
    }
  });

  it("does not impose the Windows limit on other platforms", () => {
    const resolved = { command: "agy", args: ["--print", "x".repeat(40_000)] };
    expect(() => assertSafeCliArgv(resolved, "linux")).not.toThrow();
  });

  it("turns ENAMETOOLONG into an actionable message without echoing argv", () => {
    const error = Object.assign(new Error("private prompt contents"), { code: "ENAMETOOLONG" });
    const failure = describeSpawnFailure(error, "agy");
    expect(failure).toEqual({
      message: "`agy` received too much launch data for Windows; update this provider or pass its prompt through stdin/a file",
      setup: false,
    });
    expect(failure.message).not.toContain("private prompt contents");
  });
});

describe("bounded CLI probes", () => {
  // A CLI that hands off to a helper which inherits stdout, then neither
  // exits: what codex.js + codex.exe look like while an antivirus holds the
  // new .exe. The check must answer at its timeout and stop the helper too.
  const script = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), "omb-probe-"));
    const file = join(dir, "cli.cjs");
    writeFileSync(file, body);
    return { dir, file };
  };

  it("answers at its timeout even when a helper keeps the output pipe open", async () => {
    const { dir, file } = script(`
      const { spawn } = require("node:child_process");
      const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
      require("node:fs").writeFileSync(require("node:path").join(__dirname, "helper.pid"), String(helper.pid));
      setTimeout(() => {}, 30000);
    `);
    try {
      const started = Date.now();
      const probe = await probeCli(process.execPath, [file], { timeoutMs: 1_000 });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(probe.ok).toBe(false);
      expect(probe.timedOut).toBe(true);
      expect(describeProbeFailure("codex", ["--version"], probe)).toMatch(/did not answer within \d+ seconds/);
      // the helper goes too, not only the process we started
      const helper = Number(readFileSync(join(dir, "helper.pid"), "utf8"));
      const deadline = Date.now() + 3_000;
      let alive = true;
      while (alive && Date.now() < deadline) {
        try { process.kill(helper, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
      }
      expect(alive).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("answers soon after a normal exit even when a helper outlives it", async () => {
    const { dir, file } = script(`
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit", detached: true }).unref();
      process.stdout.write("tool 1.2.3\\n");
      process.exit(0);
    `);
    try {
      const started = Date.now();
      const probe = await probeCli(process.execPath, [file], { timeoutMs: 20_000 });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(probe.ok).toBe(true);
      expect(probe.stdout.trim()).toBe("tool 1.2.3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("reports a failing CLI with its exit code and output", async () => {
    const { dir, file } = script(`console.error("Missing optional dependency @openai/codex-win32-x64"); process.exit(1);`);
    try {
      const probe = await probeCli(process.execPath, [file], { timeoutMs: 10_000 });
      expect(probe).toMatchObject({ ok: false, exitCode: 1, timedOut: false });
      const message = describeProbeFailure("codex", ["--version"], probe);
      expect(message).toContain("`codex --version` failed (exit code 1)");
      expect(message).toContain("Missing optional dependency");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retains the exception before a long stack and minified source", () => {
    const stderr = "x".repeat(10_000) + "\nTypeError: worker cannot start\n" +
      Array.from({ length: 20 }, (_, i) => `    at worker${i} (index.js:619:967006)`).join("\n");
    const message = describeProbeFailure("cursor-agent", ["--version"], {
      ok: false, exitCode: 1, timedOut: false, stdout: "", stderr, ms: 10,
    });
    expect(message).toContain("TypeError: worker cannot start");
    expect(message).toContain("worker19");
    expect(message.length).toBeLessThan(1_700);
    expect(message).not.toContain("x".repeat(100));
  });

  it("says a missing CLI is not installed", async () => {
    const probe = await probeCli("omb-no-such-cli-anywhere", ["--version"], { timeoutMs: 5_000 });
    expect(probe.launchError).toBe("ENOENT");
    expect(describeProbeFailure("omb-no-such-cli-anywhere", ["--version"], probe)).toContain("isn't installed");
  });
});
