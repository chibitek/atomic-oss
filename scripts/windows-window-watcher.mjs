// A WinEvent hook that records every top-level window that becomes visible on
// this desktop, with the process that owns it. Windows CI uses it to prove the
// app opens no console windows (the "windows popping up everywhere" report).
// Shared by the smoke scripts; Windows only.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Start the watcher; resolves once it is hooked. `sees` is true when a
 * canary window (`start`, which always opens a console) was recorded. */
export async function startWindowWatcher(dir) {
  const script = join(dir, "watch-windows.ps1");
  const log = join(dir, "windows.jsonl");
  writeFileSync(script, `param([string]$Out)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class AtomicWindowWatch {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
  static string outPath; static WinEventProc keep;
  static string Esc(string s) { return (s ?? "").Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\""); }
  static void On(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;
    if (GetAncestor(hwnd, 2) != hwnd || !IsWindowVisible(hwnd)) return;
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var cls = new StringBuilder(256); GetClassName(hwnd, cls, 256);
    var title = new StringBuilder(256); GetWindowText(hwnd, title, 256);
    string name = "";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch {}
    File.AppendAllText(outPath, "{\\"pid\\":" + pid + ",\\"process\\":\\"" + Esc(name) + "\\",\\"class\\":\\"" + Esc(cls.ToString()) + "\\",\\"title\\":\\"" + Esc(title.ToString()) + "\\"}\\n");
  }
  public static void Run(string path) {
    outPath = path; keep = On;
    // EVENT_OBJECT_SHOW, out of context, every process
    if (SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, keep, 0, 0, 0) == IntPtr.Zero) { File.AppendAllText(path, "{\\"error\\":\\"hook\\"}\\n"); return; }
    File.AppendAllText(path, "{\\"ready\\":true}\\n");
    MSG msg; while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {}
  }
}
"@
[AtomicWindowWatch]::Run($Out)
`);
  writeFileSync(log, "");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Out", log], { stdio: "ignore", windowsHide: true });
  for (let i = 0; i < 60 && !/ready|error/.test(readFileSync(log, "utf8")); i++) await sleep(500);
  const comspec = process.env.ComSpec ?? "cmd.exe";
  spawnSync(comspec, ["/d", "/c", `start "atomic-canary-${process.pid}" cmd.exe /d /c "ping -n 3 127.0.0.1 >nul"`], { windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
  await sleep(4_000);
  const sees = readFileSync(log, "utf8").split(/\r?\n/).some((line) => line.includes('"pid"'));
  writeFileSync(log, "");
  const entries = () => (existsSync(log) ? readFileSync(log, "utf8") : "").split(/\r?\n/).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((entry) => entry && entry.pid !== undefined);
  return {
    sees,
    entries,
    clear: () => writeFileSync(log, ""),
    stop: () => { if (child.exitCode === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); },
  };
}

/** Console and terminal windows: what a hidden launch must never show. */
export const CONSOLE_CLASSES = new Set(["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow"]);
