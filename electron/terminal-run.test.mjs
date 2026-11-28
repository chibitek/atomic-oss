import { describe, expect, it } from "vitest";

import { looksLikeCommand, runInMacTerminal, runInWindowsTerminal, terminalRunArgs, trustedTerminalCommands, windowsTerminalRunArgs } from "./terminal-launch.mjs";

describe("running an engine command in Terminal", () => {
  it("passes the command as an argument, never inside the AppleScript source", () => {
    const hostile = 'npm install -g x" & do shell script "rm -rf ~" & "';
    const args = terminalRunArgs(hostile);
    expect(args.at(-1)).toBe(hostile);
    const script = args.slice(0, -1);
    expect(script.filter((_, index) => index % 2 === 0).every((flag) => flag === "-e")).toBe(true);
    expect(script.join("\n")).not.toContain("rm -rf");
    expect(script.join("\n")).toContain("do script (item 1 of argv)");
    // backslashes and quotes stay characters of the command
    expect(terminalRunArgs('curl -fsSL "https://x.ai/cli/install.sh" | bash \\').at(-1)).toBe('curl -fsSL "https://x.ai/cli/install.sh" | bash \\');
  });

  it("refuses prose, multi-line text and option-looking input", () => {
    expect(() => terminalRunArgs("Create an Ollama API key at https://ollama.com/settings/keys, then save it")).toThrow();
    expect(() => terminalRunArgs("npm i x\nrm -rf ~")).toThrow();
    expect(() => terminalRunArgs("-e do shell script")).toThrow();
    expect(looksLikeCommand("codex login")).toBe(true);
  });

  it("only trusts commands the local server declares for this platform", () => {
    const instances = [
      { install: { command: { darwin: "npm install -g @openai/codex", win32: "npm install -g @openai/codex" }, signInCommand: "codex login" } },
      { install: { command: { darwin: "Create a key, then save it in Settings" } } },
      { install: { key: { config: "ollamaCloud", url: "https://ollama.com/settings/keys" } } },
      { snapshot: { update: { command: "npm install -g @anthropic-ai/claude-code" } } },
    ];
    expect([...trustedTerminalCommands(instances, "darwin")].sort()).toEqual([
      "codex login",
      "npm install -g @anthropic-ai/claude-code",
      "npm install -g @openai/codex",
    ]);
    expect(trustedTerminalCommands(null, "darwin").size).toBe(0);
  });

  it("reports success only when osascript succeeds", async () => {
    const calls = [];
    const ok = (file, args, options, done) => { calls.push({ file, args }); done(null); };
    await expect(runInMacTerminal("codex login", ok)).resolves.toBe(true);
    expect(calls[0].file).toBe("osascript");
    expect(calls[0].args.at(-1)).toBe("codex login");
    const denied = (_file, _args, _options, done) => done(new Error("Not authorized to send Apple events to Terminal"));
    await expect(runInMacTerminal("codex login", denied)).resolves.toBe(false);
    await expect(runInMacTerminal("Turn on Apple Intelligence.", ok)).resolves.toBe(false);
  });

  it("on Windows, runs a trusted command in a new PowerShell window via -EncodedCommand, never spliced", async () => {
    const hostile = "npm install -g x'; Remove-Item -Recurse $HOME; '";
    const args = windowsTerminalRunArgs(hostile);
    expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    expect(args[3]).not.toContain("Remove-Item");
    const encoded = /'-EncodedCommand','([A-Za-z0-9+/=]+)'$/.exec(args[3])?.[1];
    expect(encoded).toBeTruthy();
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(hostile);
    expect(() => windowsTerminalRunArgs("Create an Ollama API key, then save it")).toThrow();
    const calls = [];
    const ok = (file, argv, options, done) => { calls.push({ file, argv, options }); done(null); };
    await expect(runInWindowsTerminal("irm https://x.ai/cli/install.ps1 | iex", ok)).resolves.toBe(true);
    expect(calls[0]).toMatchObject({ file: "powershell.exe", options: { windowsHide: true } });
    await expect(runInWindowsTerminal("irm https://x.ai/cli/install.ps1 | iex", (_f, _a, _o, done) => done(new Error("no")))).resolves.toBe(false);
  });
});
