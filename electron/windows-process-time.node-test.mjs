import assert from "node:assert/strict";
import test from "node:test";

import { parseFileTimeUtcMs, windowsCreationTimeArgs, windowsProcessCreationTimeMs } from "./windows-process-time.mjs";

// 2026-11-22T12:00:00.123Z as FILETIME (100 ns ticks since 1601-01-01 UTC).
const WHEN_MS = Date.UTC(2026, 10, 22, 12, 0, 0, 123);
const FILETIME = String((BigInt(WHEN_MS) + 11_644_473_600_000n) * 10_000n + 4_567n);

test("reads the creation time from PowerShell's FILETIME output as epoch milliseconds", () => {
  const calls = [];
  const created = windowsProcessCreationTimeMs(4321, {
    platform: "win32",
    exec(file, args, options) {
      calls.push({ file, args, options });
      return `${FILETIME}\r\n`;
    },
  });
  assert.equal(created, WHEN_MS);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "powershell.exe");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.match(calls[0].args[3], /-Filter 'ProcessId=4321'/u);
  assert.match(calls[0].args[3], /ToFileTimeUtc\(\)/u);
  assert.equal(calls[0].options.shell, undefined);
  assert.equal(calls[0].options.windowsHide, true);
});

test("a reused pid is told apart: created after the lease means not the owner", () => {
  const leaseCreatedAt = WHEN_MS - 60_000;
  const created = windowsProcessCreationTimeMs(4321, { platform: "win32", exec: () => FILETIME });
  assert.equal(created < leaseCreatedAt, false);
  assert.equal(created < WHEN_MS + 1, true);
});

test("a failing PowerShell, a missing process and unreadable output all mean 'could not tell'", () => {
  const withOutput = (output) => windowsProcessCreationTimeMs(4321, { platform: "win32", exec: () => output });
  assert.equal(windowsProcessCreationTimeMs(4321, { platform: "win32", exec: () => { throw new Error("ENOENT"); } }), null);
  assert.equal(withOutput(""), null);
  assert.equal(withOutput("Get-CimInstance : Access denied"), null);
  assert.equal(withOutput("20261122120000.123456-300"), null);
  assert.equal(withOutput("11/22/2026 12:00:00"), null);
  assert.equal(parseFileTimeUtcMs("0"), null);
});

test("a pid that is not a plain positive integer is never interpolated or run", () => {
  let ran = 0;
  const exec = () => { ran += 1; return FILETIME; };
  for (const pid of ["4321", "1; Remove-Item C:\\", 1.5, 0, -4, Number.NaN, 2 ** 31, null, undefined, {}]) {
    assert.equal(windowsCreationTimeArgs(pid), null);
    assert.equal(windowsProcessCreationTimeMs(pid, { platform: "win32", exec }), null);
  }
  assert.equal(ran, 0);
});

test("other platforms never run PowerShell", () => {
  assert.equal(windowsProcessCreationTimeMs(4321, { platform: "darwin", exec: () => { throw new Error("must not run"); } }), null);
});
