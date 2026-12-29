// Cargo needs the same MSVC environment as a Visual Studio developer terminal.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export function parseWindowsEnvironment(output, inherited) {
  const env = { ...inherited };
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const name = line.slice(0, separator);
    for (const key of Object.keys(env)) if (key.toLowerCase() === name.toLowerCase()) delete env[key];
    env[name] = line.slice(separator + 1);
  }
  return env;
}

/** Build the cmd.exe /d /s /c command string for VsDevCmd.bat.
 * Passed with windowsVerbatimArguments: true so Node does not turn the inner
 * quotes around the Program Files path into \" that cmd.exe cannot parse. */
export function msvcDevCmdArgs(terminal) {
  return ["/d", "/s", "/c", `"call "${terminal}" -no_logo -arch=x64 -host_arch=x64 >nul && set"`];
}

export function windowsMsvcEnvironment(env = process.env) {
  const finder = path.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(finder)) throw new Error("Windows dictation requires Visual Studio Build Tools with the Visual C++ x64 toolchain.");
  const installation = execFileSync(finder, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8", timeout: 15_000 }).trim();
  if (!installation || /["%\r\n]/.test(installation)) throw new Error("Visual C++ x64 build tools were not found on the Windows build host.");
  const terminal = path.join(installation, "Common7", "Tools", "VsDevCmd.bat");
  const result = spawnSync(env.ComSpec || "cmd.exe", msvcDevCmdArgs(terminal), {
    env, encoding: "utf8", timeout: 30_000, windowsHide: true, windowsVerbatimArguments: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `VsDevCmd.bat exited with status ${result.status}`);
  return parseWindowsEnvironment(result.stdout, env);
}
