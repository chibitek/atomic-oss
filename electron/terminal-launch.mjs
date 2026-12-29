import { execFile } from "node:child_process";

// Same rule as shared/engine-commands.ts (a parity test keeps them equal):
// a one-line command that starts with a program name, never a sentence.
const PROSE = /\b(then|save it|paste|turn on|create an?|settings)\b/i;
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

export function looksLikeCommand(text) {
  if (typeof text !== "string") return false;
  const command = text.trim();
  if (!command || command.length > 500 || command !== text) return false;
  if (hasControl(command)) return false;
  const program = command.split(/\s+/, 1)[0];
  if (!/^[a-z][a-z0-9._-]*$/.test(program)) return false;
  if (command.includes("\u2192")) return false;
  if (/[.!?]$/.test(command)) return false;
  return !PROSE.test(command);
}

/** The commands this computer's own server declares for its engines on this
 * platform: install one-liners, sign-in commands and update commands. Only
 * these may be run in Terminal; anything else from the renderer is copied,
 * never executed. */
export function trustedTerminalCommands(instances, platform) {
  const out = new Set();
  for (const instance of Array.isArray(instances) ? instances : []) {
    const install = instance?.install;
    for (const command of [install?.command?.[platform], install?.signInCommand, instance?.snapshot?.update?.command]) {
      if (looksLikeCommand(command)) out.add(command);
    }
  }
  return out;
}

/** osascript arguments that open a Terminal window and run `command` there.
 * The command is never spliced into AppleScript source: it travels as the
 * script's own argument (argv), so quotes, backslashes or `" & do shell
 * script "...` inside it are just characters of the command. */
export function terminalRunArgs(command) {
  if (!looksLikeCommand(command)) throw new Error("Not a command");
  return [
    "-e", "on run argv",
    "-e", 'tell application "Terminal"',
    "-e", "activate",
    "-e", "do script (item 1 of argv)",
    "-e", "end tell",
    "-e", "end run",
    command,
  ];
}

/** Run a trusted engine command in a new Terminal window (macOS). Resolves
 * true once osascript reports success; false (Automation permission denied,
 * no Terminal) lets the caller fall back to copy and a blank terminal. */
export function runInMacTerminal(command, run = execFile) {
  let args;
  try { args = terminalRunArgs(command); } catch { return Promise.resolve(false); }
  return new Promise((resolve) => {
    try {
      run("osascript", args, { timeout: 15_000 }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}

/** powershell.exe arguments that open a new PowerShell window and run
 * `command` there (Windows). The command travels as -EncodedCommand
 * (base64 of its UTF-16LE text), so the only text spliced into the outer
 * script is [A-Za-z0-9+/=]: quotes, `;` or `$(...)` inside the command stay
 * characters of the command, never of the launcher. -NoExit keeps the window
 * open so the person can read the result. */
export function windowsTerminalRunArgs(command) {
  if (!looksLikeCommand(command)) throw new Error("Not a command");
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  return [
    "-NoProfile", "-NonInteractive", "-Command",
    `Start-Process powershell.exe -ArgumentList '-NoExit','-EncodedCommand','${encoded}'`,
  ];
}

/** Run a trusted engine command in a new PowerShell window (Windows).
 * Resolves true once the hidden launcher exits cleanly; false lets the
 * caller fall back to copy and a blank terminal. */
export function runInWindowsTerminal(command, run = execFile) {
  let args;
  try { args = windowsTerminalRunArgs(command); } catch { return Promise.resolve(false); }
  return new Promise((resolve) => {
    try {
      run("powershell.exe", args, { timeout: 15_000, windowsHide: true }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}

/** Resolve only after the launcher really spawns or reports an error. */
function launch(executable, args, options, run = execFile) {
  return new Promise((resolve) => {
    let child;
    try {
      child = run(executable, args, options);
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (ok) child.unref?.();
      resolve(ok);
    };
    child.once("spawn", () => finish(true));
    child.once("error", () => finish(false));
  });
}

/** Open a blank terminal. Installer text is deliberately not accepted here,
 * so renderer-controlled input can never become a process argument. */
export async function openBlankTerminal(platform = process.platform, run = execFile) {
  if (platform === "darwin") {
    // LaunchServices, not AppleScript: `tell application "Terminal"` is an
    // Apple Event, which a hardened-runtime app may send only with the
    // Automation permission (and an entitlement Atomic does not carry). It
    // failed silently and left the person with nothing to paste into.
    return launch("/usr/bin/open", ["-a", "Terminal"], undefined, run);
  }
  if (platform === "win32") {
    // Launched directly, PowerShell's stdin and stdout are pipes to this app,
    // and from the windowless app it gets no visible window: the app reports
    // a terminal nobody can see or type into. A hidden PowerShell hands the
    // real one to Start-Process, which gives it a console window of its own.
    // The command is fixed text.
    return launch(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Start-Process powershell.exe"],
      { windowsHide: true },
      run,
    );
  }
  if (platform === "linux") {
    for (const terminal of ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]) {
      if (await launch(terminal, [], undefined, run)) return true;
    }
  }
  return false;
}
