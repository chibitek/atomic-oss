import assert from "node:assert/strict";
import test from "node:test";

import {
  listProcesses,
  listProcessesSync,
  parseWindowsProcessTable,
  selectBundleProcesses,
  signalTargets,
} from "./bundle-process-sweep.mjs";

const ENGINE = "C:\\Program Files\\Atomic\\resources\\browser-engine";
const CANNED = JSON.stringify([
  { ProcessId: 0, ParentProcessId: 0, ExecutablePath: null },
  { ProcessId: 4, ParentProcessId: 0, ExecutablePath: null },
  { ProcessId: 900, ParentProcessId: 4, ExecutablePath: "C:\\Windows\\explorer.exe" },
  { ProcessId: 4000, ParentProcessId: 900, ExecutablePath: "C:\\Program Files\\Atomic\\Atomic.exe" },
  { ProcessId: 4100, ParentProcessId: 4000, ExecutablePath: `${ENGINE}\\agent-browser.exe` },
  { ProcessId: 4200, ParentProcessId: 7777, ExecutablePath: "c:\\program files\\atomic\\resources\\browser-engine\\chrome\\chrome-headless-shell.exe" },
  { ProcessId: 4300, ParentProcessId: 900, ExecutablePath: "C:\\Program Files\\Atomic\\resources\\browser-engine-other\\x.exe" },
  { ProcessId: "5", ParentProcessId: 1, ExecutablePath: `${ENGINE}\\bad.exe` },
]);
const roots = [{ path: ENGINE, kind: "directory" }];

test("parses the PowerShell listing: executable paths, no groups, a dead parent reads as an orphan", () => {
  const rows = parseWindowsProcessTable(`\r\n${CANNED}\r\n`);
  assert.deepEqual(rows.map((row) => row.pid), [900, 4000, 4100, 4200, 4300]);
  assert.ok(rows.every((row) => row.pgid === 0));
  assert.equal(rows.find((row) => row.pid === 4100).ppid, 4000);
  assert.equal(rows.find((row) => row.pid === 4200).ppid, 1);
});

test("a single process arrives as one object, and unreadable output is an empty table", () => {
  assert.deepEqual(parseWindowsProcessTable(JSON.stringify({ ProcessId: 12, ParentProcessId: 12, ExecutablePath: "C:\\a.exe" })), [
    { pid: 12, ppid: 12, pgid: 0, command: "C:\\a.exe" },
  ]);
  assert.deepEqual(parseWindowsProcessTable("Get-CimInstance : Access denied"), []);
  assert.deepEqual(parseWindowsProcessTable(""), []);
});

test("Windows rows select by bundle directory, ignoring case and sibling folders", () => {
  const rows = parseWindowsProcessTable(CANNED);
  assert.deepEqual(selectBundleProcesses(rows, { roots, selfPid: 4000 }).map((row) => row.pid), [4100, 4200]);
  assert.deepEqual(selectBundleProcesses(rows, { roots, orphansOnly: true, selfPid: 4000 }).map((row) => row.pid), [4200]);
  assert.deepEqual(signalTargets(selectBundleProcesses(rows, { roots, selfPid: 4000 })), { groups: [], pids: [4100, 4200] });
});

test("win32 listing runs PowerShell through execFile with a fixed argument array", async () => {
  const calls = [];
  const rows = await listProcesses({
    platform: "win32",
    exec(file, args, options, callback) {
      calls.push({ file, args, options });
      callback(null, CANNED);
    },
  });
  assert.equal(rows.length, 5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "powershell.exe");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.match(calls[0].args[3], /^Get-CimInstance Win32_Process \|/u);
  assert.equal(calls[0].options.shell, undefined);
  assert.equal(calls[0].options.windowsHide, true);

  const sync = listProcessesSync({ platform: "win32", exec: (file, args) => { calls.push({ file, args }); return CANNED; } });
  assert.equal(sync.length, 5);
  assert.deepEqual(calls[1].args, calls[0].args);
});

test("a failed win32 listing is an empty table, never a throw", async () => {
  assert.deepEqual(await listProcesses({ platform: "win32", exec: (_f, _a, _o, callback) => callback(new Error("ENOENT")) }), []);
  assert.deepEqual(listProcessesSync({ platform: "win32", exec: () => { throw new Error("ENOENT"); } }), []);
});
